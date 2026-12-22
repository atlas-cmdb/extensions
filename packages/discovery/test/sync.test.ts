import { describe, expect, it } from 'vitest';
import { AtlasApiError } from '@atlas-cmdb/extension-sdk/server';
import { agentJson, eachSource, inParts, sync, TooLarge, type Item, type Link } from '../src/index.js';
import { fakeAtlas } from '../src/fake.js';

const item = (ref: string, more: Partial<Item> = {}): Item => ({ ref, category: 'servers', name: ref, ...more });
const link = (from: string, to: string, more: Partial<Link> = {}): Link => ({
	from, to, type: 'hosted_on', key: 'host', ...more
});

describe('sync', () => {
	it('creates assets and relations once, and changes only what is different', async () => {
		const atlas = fakeAtlas();
		const items = [item('host-1'), item('host-2'), item('vm')];
		expect(await sync(atlas.ctx(), 'x', 'src', { items, links: [link('vm', 'host-1')] })).toMatchObject({ created: 3, linked: 1 });
		expect(await sync(atlas.ctx(), 'x', 'src', { items, links: [link('vm', 'host-1')] })).toMatchObject({
			created: 0, unchanged: 3, linked: 0, unlinked: 0
		});
		// moved to another host, then the host is unknown
		await sync(atlas.ctx(), 'x', 'src', { items, links: [link('vm', 'host-2')] });
		expect(atlas.drawn()).toEqual(['vm -hosted_on-> host-2']);
		await sync(atlas.ctx(), 'x', 'src', { items, links: [] });
		expect(atlas.drawn()).toEqual([]);
	});

	it('sends a state only when it changed at the source', async () => {
		const atlas = fakeAtlas();
		const run = (...items: Item[]) => sync(atlas.ctx(), 'x', 'src', { items, links: [] });
		await run(item('vm', { state: 'ACTIVE' }));
		atlas.asset('vm')!.state = 'MAINTENANCE';
		await run(item('vm', { state: 'ACTIVE' }));
		expect(atlas.asset('vm')!.state).toBe('MAINTENANCE');
		await run(item('vm', { state: 'INACTIVE' }));
		expect(atlas.asset('vm')!.state).toBe('INACTIVE');
		// gone, set inactive by the stale policy, and back again
		await run();
		await run(item('vm', { state: 'ACTIVE' }));
		expect(atlas.asset('vm')!.state).toBe('ACTIVE');
	});

	it('goes on without what Atlas refuses, and keeps relations it can not judge', async () => {
		const atlas = fakeAtlas();
		const items = Array.from({ length: 250 }, (_, i) => item(`vm-${i}`));
		const links = [link('vm-1', 'vm-2'), link('vm-3', 'vm-4')];
		await sync(atlas.ctx(), 'x', 'src', { items, links });
		atlas.refuse.add('vm-1');
		atlas.ambiguous.add('vm-3');
		atlas.deleted.add('vm-5');
		const result = await sync(atlas.ctx(), 'x', 'src', { items, links });
		expect(result).toMatchObject({ refused: 1, ambiguous: 1, deleted: 1, unlinked: 0 });
		expect(result.assets.size).toBe(247);
		expect(atlas.drawn()).toHaveLength(2);
		expect(atlas.log.join('\n')).toContain('vm-1: The item was refused');
	});

	it('groups redundant links, and fills fields only where they exist', async () => {
		const atlas = fakeAtlas({ switched: ['servers'] });
		await sync(atlas.ctx(), 'x', 'src', {
			items: [item('app', { fields: { cpus: 2 } }), item('a'), item('b'), item('other', { category: 'misc', fields: { cpus: 1 } })],
			links: [link('app', 'a', { type: 'x.runs_on', key: 'a', group: 'Nodes' }), link('app', 'b', { type: 'x.runs_on', key: 'b', group: 'Nodes' })]
		});
		expect([...atlas.groups.values()]).toMatchObject([{ label: 'Nodes', min_healthy: 1, members: [{ key: 'a' }, { key: 'b' }] }]);
		expect(atlas.asset('app')!.data).toEqual({ 'x.cpus': 2 });
		expect(atlas.asset('other')!.data).toEqual({});
	});

	it('leaves out identifiers a category has no field for, and says so', async () => {
		const atlas = fakeAtlas({ identifiers: ['serial_number'] });
		const items = [item('a', { identifiers: { serial_number: 'S1', mac_address: 'm' } }), item('b', { identifiers: { mac_address: 'm' } })];
		await sync(atlas.ctx(), 'x', 'src', { items, links: [] });
		expect(atlas.observations.map(({ identifiers }) => identifiers)).toEqual([{ serial_number: 'S1' }, undefined]);
		expect(atlas.log[0]).toContain('Not every category has the fields mac_address');
	});

	it('keeps sources apart and skips items without a category', async () => {
		const atlas = fakeAtlas();
		await sync(atlas.ctx(), 'x', 'one', { items: [item('a'), item('b')], links: [link('a', 'b')] });
		await sync(atlas.ctx(), 'x', 'two', { items: [item('a'), item('none', { category: undefined })], links: [] });
		expect(atlas.assets.size).toBe(3);
		expect(atlas.drawn()).toHaveLength(1);
	});
});

describe('helpers', () => {
	it('does not split when Atlas itself fails', async () => {
		let calls = 0;
		await expect(
			inParts([1, 2, 3], async () => { calls++; throw new AtlasApiError(503, 'down', 'Down'); }, () => {})
		).rejects.toThrow('Down');
		expect(calls).toBe(1);
	});

	it('reads JSON through an agent and explains failures', async () => {
		let answer: any = { status: 200, body: '{"a":1}' };
		const atlas = fakeAtlas({ agent: () => [answer] });
		const get = agentJson(atlas.api, { credential: 'c', tags: [] });
		expect(await get('https://h/api')).toEqual({ a: 1 });
		expect(atlas.jobs[0]!.input).toMatchObject({ credential: 'c', ephemeral: true });
		await get('https://h/api', { login: false });
		expect(atlas.jobs[1]!.input.credential).toBeUndefined();
		answer = { status: 401 };
		await expect(get('https://h/api?token=x')).rejects.toThrow('h/api answered 401 (check the credential');
		answer = { status: 200, body: '{', truncated: true };
		await expect(get('https://h/api')).rejects.toThrow(TooLarge);
	});

	it('fails a run only when every source failed', async () => {
		const log: string[] = [];
		const run = async (n: number) => { if (n > 1) throw new Error('unreachable'); };
		await eachSource([1, 2], String, (line) => log.push(line), run);
		expect(log).toEqual(['2: unreachable']);
		await expect(eachSource([2, 3], String, () => {}, run)).rejects.toThrow('No source could be read');
	});
});
