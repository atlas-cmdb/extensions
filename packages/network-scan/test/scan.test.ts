import { describe, expect, it, vi } from 'vitest';
import { AtlasApiError, ExtensionError } from '@atlas-cmdb/extension-sdk/server';
import {
	agentTimeoutSeconds,
	compareIps,
	ipKey,
	parseCidr,
	pingStat,
	scanSettings,
	type PingResult
} from '../server/ping.js';
import { results, scan, summary, type ScanContext } from '../server/scan.js';

/** A record store in memory, paged like Atlas' (cursor = index). */
function fakeRecords() {
	const rows = new Map<string, { data: any; created_at: string; updated_at: string }>();
	let clock = 0;
	const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
	return {
		rows,
		putMany: vi.fn(async (records: { key: string; data: any }[]) => {
			let created = 0;
			for (const { key, data } of records) {
				const time = at();
				if (!rows.has(key)) created++;
				rows.set(key, { data, created_at: rows.get(key)?.created_at ?? time, updated_at: time });
			}
			return { created, updated: records.length - created };
		}),
		list: vi.fn(async ({ limit = 50, cursor }: { limit?: number; cursor?: string } = {}) => {
			const all = [...rows.entries()].map(([key, row]) => ({ id: key, key, ...row }));
			const start = cursor ? Number(cursor) : 0;
			return {
				data: all.slice(start, start + limit),
				next_cursor: start + limit < all.length ? String(start + limit) : null
			};
		})
	};
}

const up = (ip: string): PingResult => ({
	ip,
	online: true,
	transmitted: 3,
	received: 3,
	packet_loss: 0,
	min_ms: 0.4,
	avg_ms: 0.5,
	max_ms: 0.7
});
const down = (ip: string): PingResult => ({
	ip,
	online: false,
	transmitted: 3,
	received: 0,
	packet_loss: 100
});

function fakeCtx(settings: Record<string, unknown>, store = fakeRecords()) {
	const log: string[] = [];
	const run = vi.fn();
	const get = vi.fn(async (_path: string, _query?: Record<string, unknown>): Promise<any> => ({
		data: [],
		next_cursor: null
	}));
	const post = vi.fn();
	const api = { agents: { run }, records: () => store, get, post };
	const ctx = { settings, api, log: (line: string) => log.push(line) } as unknown as ScanContext;
	return { ctx, api: api as any, run, get, post, store, log };
}

describe('settings', () => {
	it('validates subnets and normalises settings', () => {
		expect(() => scanSettings({ subnets: ['10.0.0.0/33'] })).toThrow(/not an IP/);
		expect(() => scanSettings({ subnets: [] })).toThrow(/at least one/);
		expect(() => scanSettings({})).toThrow(/at least one/);
		expect(
			scanSettings({ subnets: '10.0.0.0/24, 10.0.1.5', 'agent-tags': 'DC1', count: '2' })
		).toEqual({ subnets: ['10.0.0.0/24', '10.0.1.5'], tags: ['dc1'], count: 2, timeout: 1000 });
		expect(scanSettings({ subnets: ['::1'], 'agent-tags': ['b', 'A', 'a'], count: null })).toEqual(
			{ subnets: ['::1'], tags: ['a', 'b'], count: 3, timeout: 1000 }
		);
	});

	it('keeps the limits of the add-on', () => {
		const subnets = ['10.0.0.1'];
		expect(() => scanSettings({ subnets, count: 0 })).toThrow('Packets per host: 1 to 10.');
		expect(() => scanSettings({ subnets, count: 11 })).toThrow('Packets per host: 1 to 10.');
		expect(() => scanSettings({ subnets, count: 2.5 })).toThrow('Packets per host');
		expect(() => scanSettings({ subnets, timeout: 99 })).toThrow('Timeout per packet: 100 to 30000 ms.');
		expect(() => scanSettings({ subnets, timeout: 30_001 })).toThrow('Timeout per packet');
		expect(() => scanSettings({ subnets, timeout: 'soon' })).toThrow('Timeout per packet');
		expect(scanSettings({ subnets, count: 10, timeout: 30_000 })).toMatchObject({ count: 10, timeout: 30_000 });
		expect(() => scanSettings({ subnets, 'agent-tags': ['dc 1!'] })).toThrow(/Invalid tag/);
	});
});

describe('addresses', () => {
	it('parses CIDRs like the agent catalog', () => {
		expect(parseCidr('10.0.0.0/30')?.size).toBe(4n);
		expect(parseCidr('10.0.0.7')?.size).toBe(1n);
		expect(parseCidr('2001:db8::/126')?.size).toBe(4n);
		expect(parseCidr('10.0.0.0/33')).toBeNull();
		expect(parseCidr('host-1')).toBeNull();
	});

	it('sizes the agent timeout by subnet and caps it at an hour', () => {
		// (4/64 + 1) * 3 packets * 1 s, plus a minute
		expect(agentTimeoutSeconds('10.0.0.0/30', 3, 1000)).toBe(64);
		expect(agentTimeoutSeconds('10.0.0.0/24', 3, 1000)).toBe(75);
		expect(agentTimeoutSeconds('10.0.0.0/8', 10, 30_000)).toBe(3600);
	});

	it('matches addresses however they are written, and sorts them numerically', () => {
		expect(ipKey('0:0::1')).toBe(ipKey('::1'));
		expect(ipKey('10.0.0.5/24')).toBe(ipKey('10.0.0.5'));
		expect(ipKey('web-1')).toBeNull();
		expect(['10.0.0.10', '::1', '10.0.0.9'].sort(compareIps)).toEqual(['10.0.0.9', '10.0.0.10', '::1']);
	});

	it('keeps the stored shape of the in-process scanner', () => {
		expect(
			pingStat({ ip: '::1', online: false, transmitted: 1, received: 0, packet_loss: 100, error: 'x' })
		).toEqual({
			ip: '::1',
			online: false,
			error: 'x',
			stats: {
				transmitted: 1,
				received: 0,
				packetLoss: 100,
				minLatency: undefined,
				avgLatency: undefined,
				maxLatency: undefined
			}
		});
	});
});

describe('scan job', () => {
	it('reconciles responding addresses in stable, site-scoped batches and retains confirmed links', async () => {
		const { ctx, api, run, get, post, store } = fakeCtx({
			subnets: ['10.0.0.0/24'],
			'reconcile-category': 'devices',
			'reconcile-site': 'DC1'
		});
		const hosts = Array.from({ length: 201 }, (_, index) => up(`10.0.0.${index + 1}`));
		run.mockResolvedValue({
			job: { id: 'scan' },
			results: [...hosts, down('10.0.0.250')]
		});
		post.mockImplementation(async (_path, { items }) => ({
			items: items.map((item: { create_name: string }) => ({
				status: 'unchanged',
				asset_id: `asset-${item.create_name}`
			}))
		}));
		await scan(ctx);
		await scan(ctx);
		expect(post.mock.calls.map(([, { items }]) => items.length)).toEqual([200, 1, 200, 1]);
		expect(post.mock.calls[0]).toEqual(post.mock.calls[2]);
		expect(post.mock.calls[0]?.[0]).toBe('assets/reconcile');
		expect(post.mock.calls[0]?.[1]).toMatchObject({ source: { agent_job_id: 'scan' } });
		expect(post.mock.calls[0]?.[1].items[0]).toEqual({
			external_id: '["dc1","4:a000001"]',
			category: 'devices',
			identifiers: { network_site: 'dc1', ip_address: '10.0.0.1' },
			create_name: '10.0.0.1'
		});
		expect(store.rows.get('10.0.0.250')?.data.asset_id).toBeNull();
		get.mockResolvedValue({
			data: [{ id: 'asset-10.0.0.1', name: 'Existing CMDB name' }],
			next_cursor: null
		});
		expect((await results(api)).rows[0]?.asset).toEqual({
			id: 'asset-10.0.0.1',
			name: 'Existing CMDB name'
		});
	});

	it('retains the ping data when the reconcile endpoint rejects a batch', async () => {
		const { ctx, run, post, store, log } = fakeCtx({
			subnets: ['::1'],
			'reconcile-category': 'devices',
			'reconcile-site': 'dc2'
		});
		run.mockResolvedValue({ job: { id: 'one' }, results: [up('::1')] });
		post.mockRejectedValue(new Error('Grant assets:reconcile'));
		await expect(scan(ctx)).resolves.toMatchObject({ failed: 0, saved: 1 });
		expect(store.rows.get('::1')?.data).toMatchObject({ online: true, asset_id: null });
		expect(log).toContain('Asset reconciliation failed: Grant assets:reconcile');
	});

	it('pings each subnet through an agent job and stores ping_stat records by ip', async () => {
		const { ctx, run, store, log } = fakeCtx({
			subnets: ['10.0.0.0/30', '10.9.0.0/24'],
			'agent-tags': ['dc1'],
			count: 3,
			timeout: 1000
		});
		run
			.mockResolvedValueOnce({ job: { id: 'job-a' }, results: [up('10.0.0.1'), down('10.0.0.2')] })
			.mockRejectedValueOnce(
				new AtlasApiError(
					409,
					'agent_unavailable',
					'No agent can run this job: ams-1: 10.9.0.0/24 is outside the allowed networks'
				)
			);

		await expect(scan(ctx)).resolves.toEqual({ subnets: 2, failed: 1, saved: 2 });

		expect(run).toHaveBeenCalledTimes(2);
		expect(run.mock.calls[0]).toEqual([
			'net.ping',
			{ targets: ['10.0.0.0/30'], count: 3, timeout_ms: 1000 },
			{ tags: ['dc1'], timeoutSeconds: 64 }
		]);
		expect(store.putMany).toHaveBeenCalledTimes(1);
		expect(store.putMany.mock.calls[0]![0].map((record: { key: string }) => record.key)).toEqual([
			'10.0.0.1',
			'10.0.0.2'
		]);
		expect(store.rows.get('10.0.0.1')!.data).toMatchObject({
			ip: '10.0.0.1',
			online: true,
			stats: { received: 3, packetLoss: 0, avgLatency: 0.5 },
			last_seen: expect.any(String)
		});
		expect(store.rows.get('10.0.0.2')!.data).toMatchObject({ online: false, last_seen: null });
		expect(log).toEqual([
			'10.0.0.0/30: 1 of 2 online (4 address(es), job job-a)',
			'10.9.0.0/24: No agent can run this job: ams-1: 10.9.0.0/24 is outside the allowed networks'
		]);
	});

	it('stores a whole /24 in one bulk write, not one request per address', async () => {
		const { ctx, run, store, log } = fakeCtx({ subnets: ['192.168.1.0/24'] });
		const hosts = Array.from({ length: 254 }, (_, i) => `192.168.1.${i + 1}`);
		run.mockResolvedValue({
			job: { id: 'job-24' },
			results: hosts.map((ip, i) => (i < 12 ? up(ip) : down(ip)))
		});
		await expect(scan(ctx)).resolves.toEqual({ subnets: 1, failed: 0, saved: 254 });
		expect(store.putMany).toHaveBeenCalledTimes(1);
		expect(store.rows.size).toBe(254);
		expect(log).toEqual(['192.168.1.0/24: 12 of 254 online (256 address(es), job job-24)']);
	});

	it('remembers when an address that went offline last answered', async () => {
		const store = fakeRecords();
		const first = fakeCtx({ subnets: ['10.0.0.1'] }, store);
		first.run.mockResolvedValue({ job: { id: 'j1' }, results: [up('10.0.0.1')] });
		await scan(first.ctx);
		const seen = store.rows.get('10.0.0.1')!.data.last_seen;
		expect(seen).toEqual(expect.any(String));

		const second = fakeCtx({ subnets: ['10.0.0.1'] }, store);
		second.run.mockResolvedValue({ job: { id: 'j2' }, results: [down('10.0.0.1')] });
		await scan(second.ctx);
		expect(store.rows.get('10.0.0.1')!.data).toMatchObject({ online: false, last_seen: seen });
	});

	it('fails the run when no subnet could be scanned', async () => {
		const { ctx, run, log } = fakeCtx({ subnets: ['10.0.0.1', '10.0.0.2'], count: 1, timeout: 100 });
		run.mockRejectedValue(new Error('No agent is registered'));
		await expect(scan(ctx)).rejects.toThrow('No subnet could be scanned');
		expect(log).toEqual(['10.0.0.1: No agent is registered', '10.0.0.2: No agent is registered']);
	});

	it('fails with a clear message on invalid settings, without starting agent jobs', async () => {
		const { ctx, run } = fakeCtx({ subnets: ['10.0.0.0/24', 'not-a-net'] });
		const failure = scan(ctx);
		await expect(failure).rejects.toBeInstanceOf(ExtensionError);
		await expect(failure).rejects.toThrow('Settings: "not-a-net" is not an IP address or CIDR.');
		expect(run).not.toHaveBeenCalled();
	});

	it('counts a subnet whose results could not be stored as failed', async () => {
		const store = fakeRecords();
		store.putMany.mockRejectedValue(new AtlasApiError(507, 'record_limit', 'The extension reached its record limit'));
		const { ctx, run, log } = fakeCtx({ subnets: ['10.0.0.1'] }, store);
		run.mockResolvedValue({ job: { id: 'j' }, results: [up('10.0.0.1')] });
		await expect(scan(ctx)).rejects.toThrow('No subnet could be scanned');
		expect(log).toEqual(['10.0.0.1: The extension reached its record limit']);
	});
});

describe('functions', () => {
	async function scanned() {
		const store = fakeRecords();
		const { ctx, run, api, get } = fakeCtx({ subnets: ['10.0.0.0/28', '2001:db8::1'] }, store);
		run
			.mockResolvedValueOnce({
				job: { id: 'j1' },
				results: [up('10.0.0.10'), down('10.0.0.2'), up('10.0.0.9')]
			})
			.mockResolvedValueOnce({ job: { id: 'j2' }, results: [up('2001:db8::1')] });
		await scan(ctx);
		return { api, get };
	}

	it('lists stored pings sorted by address, joined with assets by IP', async () => {
		const { api, get } = await scanned();
		get.mockImplementation(async (_path, query) =>
			query?.cursor
				? { data: [{ id: 'a2', name: 'printer', data: { addresses: ['2001:DB8:0::1'] } }], next_cursor: null }
				: {
						data: [
							{ id: 'a1', name: 'web-1', data: { ip: '10.0.0.9/24', vlan: 10 } },
							{ id: 'a3', name: '10.0.0.2', data: null }
						],
						next_cursor: 'p2'
					}
		);
		const found = await results(api, {});
		expect(get).toHaveBeenCalledWith('assets', { limit: 100, cursor: null });
		expect(found).toMatchObject({ total: 4, online: 3, truncated: false, last_scan: expect.any(String) });
		expect(found.rows.map((row) => [row.ip, row.online, row.asset?.name ?? null])).toEqual([
			['10.0.0.2', false, '10.0.0.2'],
			['10.0.0.9', true, 'web-1'],
			['10.0.0.10', true, null],
			['2001:db8::1', true, 'printer']
		]);
		expect(found.rows[1]).toMatchObject({ latency_ms: 0.5, packet_loss: 0, error: null });
	});

	it('skips the asset lookup on request or without asset access', async () => {
		const { api, get } = await scanned();
		await results(api, { assets: false });
		expect(get).not.toHaveBeenCalled();
		get.mockRejectedValue(new AtlasApiError(403, 'insufficient_scope', 'Missing scope'));
		expect((await results(api, null)).rows.every((row) => row.asset === null)).toBe(true);
	});

	it('summarises online and total addresses', async () => {
		const { api } = await scanned();
		expect(await summary(api)).toMatchObject({ total: 4, online: 3, truncated: false });
		expect(await summary(fakeCtx({}).api)).toEqual({ total: 0, online: 0, last_scan: null, truncated: false });
	});
});
