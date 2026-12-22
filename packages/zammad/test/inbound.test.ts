import { beforeEach, describe, expect, it } from 'vitest';
import type { InboundRequest } from '@atlas-cmdb/extension-sdk/server';
import { clearCategoryCache, contractAsset, inbound, parseIds } from '../server/inbound.js';
import { clearTicketCache, lookupAssetTickets } from '../server/tickets.js';
import { ASSET_A, ASSET_B, CATEGORY, assets, categories, fakeCtx, json, ORG } from './fakes.js';

const request = (endpoint: string, path = '', query: InboundRequest['query'] = {}, extra: Partial<InboundRequest> = {}): InboundRequest => ({
	endpoint,
	method: 'GET',
	path,
	query,
	headers: {},
	body: null,
	...extra
});

const printer = {
	id: ASSET_A,
	title: 'Printer 1',
	type: { id: CATEGORY, title: 'Office / Printers' },
	status: 'active',
	url: `https://atlas.example.test/dashboard/${ORG}/assets/${ASSET_A}`,
	attributes: [
		{ label: 'IP address', value: '10.0.0.5' },
		{ label: 'Ports', value: '2' }
	]
};

// known vector: HMAC-SHA256 of BODY with the secret "s3cret"
const BODY =
	'{"event":"asset.linked","asset_id":"6f1c2d3e-4a5b-4c6d-8e7f-901234567890","origin":"ui","ticket":{"id":7,"number":"10007","title":"Printer"},"user":{"id":3,"login":"agent"},"occurred_at":"2026-11-28T10:00:00Z"}';
const SIGNATURE = 'sha256=d460503c452ce2dceae665dbb6810b497357436a08179a761e6878688ac893a6';

beforeEach(() => {
	clearCategoryCache();
	clearTicketCache();
});

describe('inbound API', () => {
	const ctx = () => fakeCtx(() => json([]), { 'webhook-secret': 's3cret' });

	it('ping names the organisation', async () => {
		expect(await inbound(request('ping'), ctx())).toEqual({
			status: 200,
			body: { ok: true, organization: { id: ORG, name: 'Datalab' } }
		});
	});

	it('asset-types lists the categories', async () => {
		expect(await inbound(request('asset-types'), ctx())).toEqual({
			status: 200,
			body: { types: [{ id: expect.any(String), title: 'Office' }, { id: CATEGORY, title: 'Office / Printers' }] }
		});
	});

	it('assets?ids= answers the contract shape and leaves unknown and deleted ids out', async () => {
		const unknown = '00000000-0000-4000-8000-000000000000';
		const answer = await inbound(request('assets', '', { ids: `${ASSET_A}, ${unknown},${ASSET_B}` }), ctx());
		expect(answer).toEqual({ status: 200, body: { assets: [printer] } });
	});

	it('accepts ids as a comma list and as a repeated key', async () => {
		const upper = ASSET_A.toUpperCase();
		expect(parseIds(`${ASSET_A},${ASSET_B}`)).toEqual([ASSET_A, ASSET_B]);
		expect(parseIds([ASSET_A, `${ASSET_B}, ${upper}`])).toEqual([ASSET_A, ASSET_B]);
		const repeated = await inbound(request('assets', '', { ids: [ASSET_A, ASSET_A] }), ctx());
		expect(repeated).toEqual({ status: 200, body: { assets: [printer] } });

		const many = Array.from({ length: 150 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
		expect(parseIds(many.join(','))).toHaveLength(100);
	});

	it('refuses missing ids and leaves non-UUID ids out', async () => {
		expect(await inbound(request('assets', '', {}), ctx())).toMatchObject({ status: 400 });
		expect(await inbound(request('assets', '', { ids: 'abc' }), ctx())).toMatchObject({
			status: 200,
			body: { assets: [] }
		});
		const mixed = await inbound(request('assets', '', { ids: `abc,${ASSET_A},12345` }), ctx());
		expect(mixed).toMatchObject({ status: 200 });
		expect((mixed.body as { assets: { id: string }[] }).assets.map((asset) => asset.id)).toEqual([ASSET_A]);
	});

	it('assets/search passes query, type and a capped limit to the asset API', async () => {
		const fake = ctx();
		const answer = await inbound(request('assets', 'search', { query: 'printer', type: CATEGORY, limit: '500' }), fake);
		expect(answer.status).toBe(200);
		expect((answer.body as { assets: unknown[] }).assets).toContainEqual(printer);
		expect(fake.calls.api).toContain(`GET assets?q=printer&category=${CATEGORY}&limit=100`);
	});

	it.each([
		[{ limit: '0' }],
		[{ limit: 'ten' }],
		[{ type: 'servers' }],
		[{ query: 'x'.repeat(201) }]
	])('assets/search refuses %o', async (query) => {
		expect(await inbound(request('assets', 'search', query), ctx())).toMatchObject({ status: 400 });
	});

	it('answers 404 for unknown paths', async () => {
		expect(await inbound(request('assets', 'nope'), ctx())).toMatchObject({ status: 404 });
		expect(await inbound(request('ping', 'extra'), ctx())).toMatchObject({ status: 404 });
		expect(await inbound(request('webhooks', 'other', {}, { method: 'POST', body: BODY }), ctx())).toMatchObject({ status: 404 });
	});

	it('keeps attributes to labelled plain values, never secrets', () => {
		const shaped = contractAsset(assets[ASSET_A] as never, categories.find(({ id }) => id === CATEGORY), { atlasUrl: '', organizationId: ORG });
		expect(shaped.attributes.map((a) => a.label)).toEqual(['IP address', 'Ports']);
		expect(JSON.stringify(shaped)).not.toContain('hunter2');
	});
});

describe('ticket-links webhook', () => {
	const webhook = (body: string, signature?: string) =>
		request('webhooks', 'ticket-links', {}, {
			method: 'POST',
			body,
			headers: signature ? { 'x-zammad-signature': signature } : {}
		});

	it('verifies the signature against a known vector and drops the cached tickets', async () => {
		const fake = fakeCtx(() => json([]), { 'webhook-secret': 's3cret' });
		await lookupAssetTickets(fake, ASSET_A);
		expect(await inbound(webhook(BODY, SIGNATURE), fake)).toEqual({ status: 204, body: null });
		expect(await inbound(webhook(BODY, SIGNATURE), fake)).toEqual({ status: 204, body: null }); // idempotent
		await lookupAssetTickets(fake, ASSET_A);
		expect(fake.calls.zammad).toHaveLength(2);
	});

	it('answers 401 on a bad, missing or unconfigured signature', async () => {
		const fake = fakeCtx(() => json([]), { 'webhook-secret': 's3cret' });
		expect(await inbound(webhook(BODY, SIGNATURE.replace(/.$/, '0')), fake)).toMatchObject({ status: 401 });
		expect(await inbound(webhook(BODY), fake)).toMatchObject({ status: 401 });
		expect(await inbound(webhook(BODY.replace('ui', 'ai'), SIGNATURE), fake)).toMatchObject({ status: 401 });
		expect(await inbound(webhook(BODY, SIGNATURE), fakeCtx(() => json([])))).toMatchObject({ status: 401 });
	});

	it('ignores echoes of Atlas’ own changes (origin api)', async () => {
		const secret = 's3cret';
		const { createHmac } = await import('node:crypto');
		const body = BODY.replace('"origin":"ui"', '"origin":"api"');
		const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
		const fake = fakeCtx(() => json([]), { 'webhook-secret': secret });
		await lookupAssetTickets(fake, ASSET_A);
		expect(await inbound(webhook(body, signature), fake)).toEqual({ status: 204, body: null });
		await lookupAssetTickets(fake, ASSET_A);
		expect(fake.calls.zammad).toHaveLength(1);
	});

	it('answers 400 for a signed body that breaks the contract', async () => {
		const { createHmac } = await import('node:crypto');
		const signed = (body: string) => webhook(body, `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`);
		const fake = fakeCtx(() => json([]), { 'webhook-secret': 's3cret' });
		expect(await inbound(signed('{'), fake)).toMatchObject({ status: 400 });
		expect(await inbound(signed(BODY.replace('asset.linked', 'asset.moved')), fake)).toMatchObject({ status: 400 });
		expect(await inbound(signed(BODY.replace(ASSET_A, 'nope')), fake)).toMatchObject({ status: 400 });
		expect(await inbound(signed(BODY.replace('"origin":"ui"', '"origin":"mail"')), fake)).toMatchObject({ status: 400 });
	});
});
