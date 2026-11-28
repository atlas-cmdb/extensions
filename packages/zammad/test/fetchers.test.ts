import { describe, expect, it, vi } from 'vitest';
import { AtlasApiError } from '@atlas-cmdb/extension-sdk/server';
import { ZammadClient, ZammadError } from '../server/client.js';
import { agentFetcher, agentResponse, directFetcher, type AgentRunner } from '../server/fetchers.js';
import { clientFor } from '../server/tickets.js';
import { fakeCtx, json, ZAMMAD } from './fakes.js';

const runner = (rows: unknown[] | Error) => {
	const run = vi.fn(async () => {
		if (rows instanceof Error) throw rows;
		return { results: rows };
	});
	return { agents: { run } as unknown as AgentRunner, run };
};

describe('direct fetcher', () => {
	it('sends the token as authorization through ctx.fetch', async () => {
		const ctx = fakeCtx(() => json({ id: 1 }));
		await clientFor(ctx).health();
		const { url, init } = ctx.calls.zammad[0]!;
		expect(url.origin).toBe(ZAMMAD);
		expect(url.pathname).toBe('/api/v1/users/me');
		expect(new Headers(init!.headers).get('authorization')).toBe('Token token=top-secret');
	});

	it('honours the client timeout although ctx.fetch has its own signal', async () => {
		const fetcher = directFetcher(() => new Promise<Response>(() => undefined));
		const client = new ZammadClient(ZAMMAD, 'token', fetcher, 5);
		await expect(client.health()).rejects.toMatchObject({ error: { code: 'timeout', status: 504 } });
	});

	it('needs a token and a URL', () => {
		expect(() => clientFor(fakeCtx(() => json({}), { token: '' }))).toThrow('token');
		expect(() => clientFor(fakeCtx(() => json({}), { url: '' }))).toThrow('URL');
	});
});

describe('agent fetcher', () => {
	it('runs http.request with the tags and credential, without an Authorization header', async () => {
		const { agents, run } = runner([
			{ status: 200, headers: { 'content-type': 'application/json', 'x-total-count': '1' }, body: '[]', truncated: false }
		]);
		const client = new ZammadClient(ZAMMAD, null, agentFetcher(agents, { tags: ['dc1'], credential: 'zammad' }));
		const result = await client.tickets('org-1');
		expect(result.total).toBe(1);
		const [action, params, input] = run.mock.calls[0] as unknown as [string, any, any];
		expect(action).toBe('http.request');
		expect(params.method).toBe('GET');
		expect(params.url).toContain(`${ZAMMAD}/api/v1/tickets/search?`);
		expect(params.headers).toEqual({ accept: 'application/json' });
		expect(input).toMatchObject({ tags: ['dc1'], credential: 'zammad', ephemeral: true });
	});

	it('sends JSON bodies for the Atlas package', async () => {
		const { agents, run } = runner([{ status: 201, body: '{"asset_ids":["a"]}' }]);
		const client = new ZammadClient(ZAMMAD, null, agentFetcher(agents, { tags: [] }));
		expect(await client.linkAsset(7, 'a')).toEqual({ asset_ids: ['a'], created: true });
		const params = (run.mock.calls[0] as unknown as [string, any])[1];
		expect(params).toMatchObject({ method: 'POST', body: '{"asset_id":"a"}' });
		expect(params.headers['content-type']).toBe('application/json');
	});

	it('decodes base64 bodies (binary attachments)', async () => {
		const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
		const { agents } = runner([
			{ status: 200, headers: { 'content-type': 'image/png' }, body: bytes.toString('base64'), encoding: 'base64' }
		]);
		const client = new ZammadClient(ZAMMAD, null, agentFetcher(agents, { tags: [] }));
		const response = await client.attachment(1, 2, 3);
		expect(response.headers.get('content-type')).toBe('image/png');
		expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
	});

	it('rejects truncated answers instead of parsing half a document', async () => {
		const { agents } = runner([{ status: 200, body: '[{"id":1', truncated: true }]);
		const client = new ZammadClient(ZAMMAD, null, agentFetcher(agents, { tags: [] }));
		await expect(client.tickets('org-1')).rejects.toMatchObject({
			error: { code: 'invalid_response', status: 502 }
		});
		expect(() => agentResponse({ status: 200, body: 'x', truncated: true })).toThrow('512 KB');
	});

	it('keeps Zammad statuses and turns agent refusals into upstream errors', async () => {
		const unauthorized = new ZammadClient(ZAMMAD, null, agentFetcher(runner([{ status: 401, body: '{}' }]).agents, { tags: [] }));
		await expect(unauthorized.health()).rejects.toMatchObject({ error: { code: 'authentication', status: 401 } });

		const noAgent = runner(new AtlasApiError(409, 'no_agent', 'no online agent supports http.request'));
		const client = new ZammadClient(ZAMMAD, null, agentFetcher(noAgent.agents, { tags: ['dc9'] }));
		const failure = await client.health().catch((error) => error);
		expect(failure).toBeInstanceOf(ZammadError);
		expect(failure.error).toMatchObject({ code: 'upstream', status: 502 });
		expect(failure.message).toContain('no online agent');
	});

	it('is chosen by the route setting', async () => {
		const ctx = fakeCtx(() => json({}), { route: 'agent', token: '', credential: 'zammad', 'agent-tags': ['dc1'] });
		const run = vi.fn(async () => ({ results: [{ status: 200, body: '{}' }] }));
		(ctx.api as unknown as { agents: AgentRunner }).agents = { run } as unknown as AgentRunner;
		await clientFor(ctx).health();
		expect(run).toHaveBeenCalledTimes(2);
		expect(ctx.calls.zammad).toHaveLength(0);
	});
});
