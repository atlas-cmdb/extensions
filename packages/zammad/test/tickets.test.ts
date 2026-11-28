import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkManifest } from '@atlas-cmdb/extension-sdk/manifest';
import {
	assetTickets,
	attachment,
	calendarTickets,
	changeLink,
	clearTicketCache,
	deleteMapping,
	health,
	invalidateAsset,
	listTickets,
	lookupAssetTickets,
	mappingData,
	mappingKey,
	normalizeZammadUserMappings,
	setMapping,
	ticketView
} from '../server/tickets.js';
import { ASSET_A, fakeCtx, json, ORG, ticket, ZAMMAD } from './fakes.js';

const lookupPath = `/api/v1/integration/atlas/assets/${ASSET_A}/tickets`;
const idoit = (id: number) => ticket(id, { preferences: { idoit: { object_ids: [`${ASSET_A}@${ORG}`] } } });

beforeEach(clearTicketCache);

describe('asset reverse lookup', () => {
	it('uses the summaries the Atlas package answers', async () => {
		const ctx = fakeCtx((url) => {
			expect(url.pathname).toBe(lookupPath);
			return json([{ id: 7, number: '10007', title: 'Printer jam', state: 'open' }]);
		});
		const result = await lookupAssetTickets(ctx, ASSET_A);
		expect(result.source).toBe('package');
		expect(result.tickets).toMatchObject([
			{ id: 7, number: '10007', title: 'Printer jam', state: 'open', linked_asset_ids: [ASSET_A] }
		]);
		expect(result.tickets[0]!.zammad_url).toBe(`${ZAMMAD}/#ticket/zoom/7`);
	});

	it('loads tickets the package only names by id, and skips ones it cannot see', async () => {
		const ctx = fakeCtx((url) => {
			if (url.pathname === lookupPath) return json({ ticket_ids: [7, '8', 'x'] });
			if (url.pathname === '/api/v1/tickets/7') return json(ticket(7));
			if (url.pathname === '/api/v1/tickets/8') return json({}, 404);
			throw new Error(url.pathname);
		});
		const result = await lookupAssetTickets(ctx, ASSET_A);
		expect(result.tickets.map((t) => t.id)).toEqual([7]);
	});

	it('falls back to the preferences search only when the package is missing (404)', async () => {
		const ctx = fakeCtx((url) => {
			if (url.pathname === lookupPath) return json({ error: 'No route' }, 404);
			expect(url.pathname).toBe('/api/v1/tickets/search');
			expect(url.searchParams.get('query')).toBe(`preferences.idoit.object_ids:"${ASSET_A}@${ORG}"`);
			return json([idoit(3)]);
		});
		const result = await lookupAssetTickets(ctx, ASSET_A);
		expect(result).toMatchObject({ source: 'search', tickets: [{ id: 3 }] });
	});

	it.each([
		[401, 'authentication'],
		[403, 'permission']
	])('surfaces %i without falling back', async (status, code) => {
		const ctx = fakeCtx(() => json({}, status));
		await expect(lookupAssetTickets(ctx, ASSET_A)).rejects.toMatchObject({ error: { code, status } });
		expect(ctx.calls.zammad).toHaveLength(1);
	});

	it('caches per asset until a link changes', async () => {
		const ctx = fakeCtx(() => json([]));
		await lookupAssetTickets(ctx, ASSET_A);
		await lookupAssetTickets(ctx, ASSET_A);
		expect(ctx.calls.zammad).toHaveLength(1);
		invalidateAsset(ORG, ASSET_A.toUpperCase());
		await lookupAssetTickets(ctx, ASSET_A);
		expect(ctx.calls.zammad).toHaveLength(2);
	});

	it('only answers for assets of the organisation', async () => {
		const ctx = fakeCtx(() => json([]));
		await expect(assetTickets(ctx, { asset_id: 'nope' })).rejects.toMatchObject({ status: 400 });
		await expect(
			assetTickets(ctx, { asset_id: '00000000-0000-4000-8000-000000000000' })
		).rejects.toMatchObject({ status: 404 });
		expect(ctx.calls.zammad).toHaveLength(0);
	});
});

describe('ticket links', () => {
	it('links through the package and drops the cached list', async () => {
		const ctx = fakeCtx((url, init) => {
			if (url.pathname === lookupPath) return json([]);
			expect(url.pathname).toBe('/api/v1/integration/atlas/tickets/7/assets');
			expect(init.method).toBe('POST');
			expect(JSON.parse(String(init.body))).toEqual({ asset_id: ASSET_A });
			return json({ asset_ids: [ASSET_A] }, 201);
		});
		await lookupAssetTickets(ctx, ASSET_A);
		const result = await changeLink(ctx, { ticket_id: 7, asset_id: ASSET_A }, true);
		expect(result).toEqual({ asset_ids: [ASSET_A], created: true, assets: [{ id: ASSET_A, name: 'Printer 1' }] });
		await lookupAssetTickets(ctx, ASSET_A);
		expect(ctx.calls.zammad.filter((call) => call.url.pathname === lookupPath)).toHaveLength(2);
	});

	it('unlinks with DELETE and reports an existing link as not created', async () => {
		const ctx = fakeCtx((url, init) => {
			if (init.method === 'DELETE') {
				expect(url.pathname).toBe(`/api/v1/integration/atlas/tickets/7/assets/${ASSET_A}`);
				return json({ asset_ids: [] });
			}
			return json({ asset_ids: [ASSET_A] }, 200);
		});
		expect(await changeLink(ctx, { ticket_id: 7, asset_id: ASSET_A }, true)).toMatchObject({ created: false });
		expect(await changeLink(ctx, { ticket_id: 7, asset_id: ASSET_A }, false)).toEqual({ asset_ids: [], assets: [] });
	});

	it('refuses when Zammad has no Atlas package', async () => {
		const ctx = fakeCtx(() => json({}, 404));
		await expect(changeLink(ctx, { ticket_id: 7, asset_id: ASSET_A }, true)).rejects.toMatchObject({ status: 409 });
	});

	it('shows the package links on the ticket page, or the preferences references without it', async () => {
		const withPackage = fakeCtx((url) => {
			if (url.pathname === '/api/v1/integration/atlas/tickets/7/assets') return json({ asset_ids: [ASSET_A] });
			if (url.pathname === '/api/v1/tickets/7') return json(ticket(7));
			return json([]);
		});
		expect(await ticketView(withPackage, { ticket_id: 7 })).toMatchObject({
			id: 7,
			links_managed: true,
			assets: [{ id: ASSET_A, name: 'Printer 1' }],
			articles: []
		});

		const without = fakeCtx((url) => {
			if (url.pathname.startsWith('/api/v1/integration/')) return json({}, 404);
			if (url.pathname === '/api/v1/tickets/7') return json(idoit(7));
			return json([]);
		});
		expect(await ticketView(without, { id: '7' })).toMatchObject({
			links_managed: false,
			assets: [{ id: ASSET_A }]
		});
		await expect(ticketView(without, { ticket_id: 'abc' })).rejects.toMatchObject({ status: 404 });
	});
});

describe('user mappings', () => {
	it('keeps the add-on semantics: trimmed, non-empty pairs', () => {
		expect(normalizeZammadUserMappings({ ' agent-1 ': ' u1 ', empty: '', '': 'u2', n: 3 })).toEqual({ 'agent-1': 'u1' });
		expect(normalizeZammadUserMappings(['x'])).toEqual({});
	});

	it('stores mappings by a key the record store accepts and shows the Atlas users', async () => {
		const ctx = fakeCtx(() => json([ticket(1, { owner: 'Jane Doe <jane@x>' })]));
		const saved = await setMapping(ctx, { zammad_user_id: ' Jane Doe <jane@x> ', atlas_user_id: 'u1' });
		expect(saved.mappings).toEqual({ 'Jane Doe <jane@x>': 'u1' });
		expect(saved.owners).toEqual(['Jane Doe <jane@x>']);
		expect([...ctx.records.values()][0]!.key).toBe(mappingKey('Jane Doe <jane@x>'));
		expect(mappingKey('Jane Doe <jane@x>')).toMatch(/^[\w.:@/-]{1,200}$/);

		const list = await listTickets(ctx, {});
		expect(list.items[0]!.atlas_owner).toMatchObject({ id: 'u1', given_name: 'Ada', email: 'ada@example.test' });

		await expect(setMapping(ctx, { zammad_user_id: 'x', atlas_user_id: 'stranger' })).rejects.toMatchObject({ status: 400 });
		await expect(setMapping(ctx, { zammad_user_id: ' ', atlas_user_id: 'u1' })).rejects.toMatchObject({ status: 400 });

		expect((await deleteMapping(ctx, { zammad_user_id: 'Jane Doe <jane@x>' })).mappings).toEqual({});
	});

	it('stays manageable while Zammad is down', async () => {
		const data = await mappingData(fakeCtx(() => json({}, 503)));
		expect(data.owners).toEqual([]);
		expect(data.members.map((member) => member.id)).toEqual(['u1', 'u2']);
		expect(data.members[0]).not.toHaveProperty('role');
	});
});

describe('calendar source', () => {
	it('returns tickets created in the range, in the provider shape, and stops paging early', async () => {
		const page1 = [
			ticket(1, { created_at: '2026-11-20T09:00:00Z', updated_at: '2026-11-25T09:00:00Z', customer: 'ACME' }),
			ticket(2, { created_at: '2026-10-01T09:00:00Z', updated_at: '2026-11-24T09:00:00Z' }),
			...Array.from({ length: 98 }, (_, i) => ticket(100 + i, { created_at: '2026-09-01T00:00:00Z', updated_at: '2026-10-15T00:00:00Z' }))
		];
		const ctx = fakeCtx((url) => {
			expect(url.searchParams.get('sort_by')).toBe('updated_at');
			expect(url.searchParams.get('order_by')).toBe('desc');
			return json(page1, 200, { 'x-total-count': '5000' });
		});
		const events = await calendarTickets(ctx, { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' });
		expect(events).toEqual([
			{
				id: '1',
				title: 'Ticket 1',
				start: '2026-11-20T09:00:00.000Z',
				url: `https://atlas.example.test/dashboard/${ORG}/x/zammad/tickets/1`,
				kind: 'ticket',
				details: { number: '10001', state: 'open', priority: '2 normal', customer: 'ACME', group: null, owner: 'agent-1' }
			}
		]);
		expect(ctx.calls.zammad).toHaveLength(1);
		await expect(calendarTickets(ctx, { from: 'x', to: 'y' })).rejects.toMatchObject({ status: 400 });
	});

	it('links to Zammad when Atlas has no public URL', async () => {
		const ctx = { ...fakeCtx(() => json([ticket(1, { created_at: '2026-11-20T09:00:00Z' })])), atlasUrl: '' };
		const [event] = await calendarTickets(ctx, { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' });
		expect(event!.url).toBe(`${ZAMMAD}/#ticket/zoom/1`);
	});
});

describe('MCP tools', () => {
	const manifest = JSON.parse(readFileSync(new URL('../atlas-extension.json', import.meta.url), 'utf8'));

	it('is a valid manifest whose tools keep the former input schemas', () => {
		expect(checkManifest({ ...manifest, image: `ghcr.io/atlas-cmdb/zammad@sha256:${'0'.repeat(64)}` })).toMatchObject({ ok: true });
		const tools = Object.fromEntries(manifest.contributes.mcpTools.map((tool: any) => [tool.name, tool]));
		expect(Object.keys(tools)).toEqual(['list_tickets', 'get_ticket', 'list_asset_tickets']);
		expect(Object.keys(tools.list_tickets.input.properties)).toEqual(['text', 'limit', 'offset']);
		expect(tools.list_tickets.input.properties.limit).toMatchObject({ minimum: 1, maximum: 100, default: 25 });
		expect(tools.get_ticket.input.required).toEqual(['ticket_id']);
		expect(tools.list_asset_tickets.input.properties.asset_id).toEqual({ type: 'string', format: 'uuid' });
	});

	it('list_tickets pages by offset and searches the text', async () => {
		const ctx = fakeCtx(() => json([ticket(1)], 200, { 'x-total-count': '60' }));
		const result = await listTickets(ctx, { text: 'printer', limit: 20, offset: 40 });
		const url = ctx.calls.zammad[0]!.url;
		expect(url.searchParams.get('query')).toBe('printer');
		expect(url.searchParams.get('page')).toBe('3');
		expect(url.searchParams.get('per_page')).toBe('20');
		expect(result).toMatchObject({ total: 60, count: 1, items: [{ id: 1 }] });
	});

	it('get_ticket and list_asset_tickets take the tool arguments', async () => {
		const ctx = fakeCtx((url) => {
			if (url.pathname === lookupPath) return json([{ id: 7, number: '10007', title: 'Jam' }]);
			if (url.pathname === '/api/v1/tickets/7') return json(ticket(7));
			if (url.pathname.startsWith('/api/v1/ticket_articles/')) return json([{ id: 1, body: 'hi', created_at: '2026-11-10T10:00:00Z' }]);
			return json({}, 404);
		});
		expect(await ticketView(ctx, { ticket_id: 7 })).toMatchObject({ id: 7, articles: [{ id: 1, body: 'hi' }] });
		expect(await assetTickets(ctx, { asset_id: ASSET_A })).toMatchObject({ source: 'package', tickets: [{ id: 7 }] });
	});
});

describe('attachment and health', () => {
	it('answers an attachment as a file with its bytes', async () => {
		const ctx = fakeCtx((url) => {
			expect(url.pathname).toBe('/api/v1/ticket_attachment/7/2/9');
			return new Response(new Uint8Array([1, 2, 3]), {
				headers: { 'content-type': 'image/png', 'content-disposition': 'inline; filename="shot.png"' }
			});
		});
		const file = (await attachment(ctx, { ticketId: 7, articleId: 2, attachmentId: 9 })) as unknown as {
			contentType: string;
			filename: string;
			body: Uint8Array;
		};
		expect(file).toMatchObject({ contentType: 'image/png', filename: 'shot.png' });
		expect([...file.body]).toEqual([1, 2, 3]);
		await expect(attachment(ctx, { ticketId: 7, articleId: 2, attachmentId: 'x' })).rejects.toMatchObject({ status: 404 });
	});

	it('reports the connection and whether Zammad has the Atlas package', async () => {
		const missing = fakeCtx((url) => (url.pathname.startsWith('/api/v1/integration/') ? json({}, 404) : json({})));
		expect(await health(missing)).toEqual({
			ok: true,
			message: 'Connected to Zammad with ticket access.',
			route: 'direct',
			atlas_package: false
		});
		expect(await health(fakeCtx(() => json([])))).toMatchObject({ atlas_package: true });
	});
});
