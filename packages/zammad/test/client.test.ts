import { describe, expect, it, vi } from 'vitest';
import { extractIdoitAssetIds, normalizeZammadBaseUrl, ZammadClient, ZammadError } from '../server/client.js';

const jsonResponse = (body: unknown, status = 200, headers?: Record<string, string>) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers }
	});

describe('Zammad client', () => {
	it('normalizes HTTPS base URLs and rejects unsafe URLs', () => {
		expect(normalizeZammadBaseUrl(' https://support.example.test///?ignored=1 ')).toBe(
			'https://support.example.test'
		);
		expect(() => normalizeZammadBaseUrl('http://support.example.test')).toThrow('HTTPS');
		expect(() => normalizeZammadBaseUrl('https://user:secret@support.example.test')).toThrow(
			'credentials'
		);
	});

	it('sends only token auth and bounded pagination parameters', async () => {
		const fetcher = vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) =>
			jsonResponse([], 200, { 'x-total-count': '42' })
		);
		const client = new ZammadClient(
			'https://support.example.test',
			'top-secret',
			fetcher as typeof fetch
		);
		const result = await client.tickets('org-1', 0, 500, 'router');
		const [url, init] = fetcher.mock.calls[0]!;
		expect(String(url)).toContain('page=1');
		expect(String(url)).toContain('per_page=100');
		expect(String(url)).toContain('expand=true');
		expect(String(url)).toContain('sort_by=updated_at');
		expect(String(url)).toContain('order_by=desc');
		expect(init!.headers).toEqual({
			Accept: 'application/json',
			Authorization: 'Token token=top-secret'
		});
		expect(result.total).toBe(42);
		expect(JSON.stringify(client)).not.toContain('top-secret');
	});

	it('passes the requested ticket sort to Zammad', async () => {
		const fetcher = vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) =>
			jsonResponse([])
		);
		const client = new ZammadClient(
			'https://support.example.test',
			'top-secret',
			fetcher as typeof fetch
		);

		await client.tickets('org-1', 1, 25, '', 'number', 'asc');

		const [url] = fetcher.mock.calls[0]!;
		expect(String(url)).toContain('sort_by=number');
		expect(String(url)).toContain('order_by=asc');
	});

	it('extracts every local reference and rejects foreign organizations', () => {
		expect(
			extractIdoitAssetIds(
				{
					idoit: {
						object_ids: ['asset-a@org-1', 'asset-b@org-1', 'asset-c@org-2', 'asset-a@org-1']
					}
				},
				'org-1'
			)
		).toEqual(['asset-a', 'asset-b']);
		expect(extractIdoitAssetIds({ 'idoit.object_ids': '["asset-a@org-1"]' }, 'org-1')).toEqual([
			'asset-a'
		]);
	});

	it('performs an exact asset search and filters false-positive results', async () => {
		const fetcher = vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) =>
			jsonResponse([
				{
					id: 1,
					number: '1001',
					title: 'match',
					preferences: { idoit: { object_ids: ['asset-a@org-1', 'asset-b@org-1'] } }
				},
				{
					id: 2,
					number: '1002',
					title: 'foreign',
					preferences: { idoit: { object_ids: ['asset-a@org-2'] } }
				}
			])
		);
		const result = await new ZammadClient(
			'https://support.example.test',
			'token',
			fetcher as typeof fetch
		).assetTickets('org-1', 'asset-a');
		expect(String(fetcher.mock.calls[0]![0])).toContain(
			encodeURIComponent('preferences.idoit.object_ids:"asset-a@org-1"')
		);
		expect(result.map(({ id }) => id)).toEqual([1]);
		expect(result[0]!.linked_asset_ids).toEqual(['asset-a', 'asset-b']);
	});

	it('loads every accessible ticket page for calendar integration', async () => {
		const firstPage = Array.from({ length: 100 }, (_, index) => ({
			id: index + 1,
			number: String(index + 1),
			title: `Ticket ${index + 1}`
		}));
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse(firstPage, 200, { 'x-total-count': '101' }))
			.mockResolvedValueOnce(
				jsonResponse([{ id: 101, number: '101', title: 'Ticket 101' }], 200, {
					'x-total-count': '101'
				})
			);

		const result = await new ZammadClient(
			'https://support.example.test',
			'token',
			fetcher as typeof fetch
		).allTickets('org-1');

		expect(result).toHaveLength(101);
		expect(String(fetcher.mock.calls[1]![0])).toContain('page=2');
	});

	it('normalizes ticket details, attachments, and chronological articles', async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({
					id: 7,
					number: '77',
					title: 'Printer',
					state: { name: 'open' },
					priority: { name: '2 normal' },
					preferences: { idoit: { object_ids: ['asset-a@org-1'] } }
				})
			)
			.mockResolvedValueOnce(
				jsonResponse([
					{
						id: 2,
						body: '<b>later</b>',
						content_type: 'text/html',
						created_at: '2025-01-02T00:00:00Z',
						attachments: [{ id: 4, filename: 'log.txt', size: 100 }]
					},
					{ id: 1, body: 'first', content_type: 'text/plain', created_at: '2025-01-01T00:00:00Z' }
				])
			);
		const result = await new ZammadClient(
			'https://support.example.test',
			'token',
			fetcher as typeof fetch
		).ticket('org-1', 7);
		expect(result.state).toBe('open');
		expect(result.articles.map(({ id }) => id)).toEqual([1, 2]);
		expect(result.articles[1]!.attachments[0]!.filename).toBe('log.txt');
		expect(result.zammad_url).toBe('https://support.example.test/#ticket/zoom/7');
	});

	it('fetches inline attachments with Zammad token authentication', async () => {
		const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
			void input;
			void init;
			return new Response(new Uint8Array([1, 2, 3]), {
				headers: { 'content-type': 'image/png' }
			});
		});
		const client = new ZammadClient(
			'https://support.example.test',
			'top-secret',
			fetcher as typeof fetch
		);

		const response = await client.attachment(201, 368, 625);
		const [url, init] = fetcher.mock.calls[0]!;

		expect(String(url)).toBe(
			'https://support.example.test/api/v1/ticket_attachment/201/368/625?view=inline'
		);
		expect(init!.headers).toEqual({
			Accept: '*/*',
			Authorization: 'Token token=top-secret'
		});
		expect(response.headers.get('content-type')).toBe('image/png');
	});

	it.each([
		[401, 'authentication', 401],
		[403, 'permission', 403],
		[404, 'not_found', 404],
		[429, 'rate_limit', 429],
		[503, 'upstream', 502]
	])('normalizes HTTP %i failures', async (status, code, normalizedStatus) => {
		const client = new ZammadClient(
			'https://support.example.test',
			'token',
			vi.fn(async () => jsonResponse({}, status)) as unknown as typeof fetch
		);
		await expect(client.health()).rejects.toMatchObject({
			error: { code, status: normalizedStatus }
		});
	});

	it('normalizes malformed JSON without exposing the token', async () => {
		const client = new ZammadClient(
			'https://support.example.test',
			'never-leak',
			vi.fn(async () => new Response('{broken', { status: 200 })) as unknown as typeof fetch
		);
		await expect(client.health()).rejects.toMatchObject({ error: { code: 'invalid_response' } });
		try {
			await client.health();
		} catch (error) {
			expect(error).toBeInstanceOf(ZammadError);
			expect(JSON.stringify(error)).not.toContain('never-leak');
		}
	});

	it('aborts timed-out requests', async () => {
		const fetcher = vi.fn(
			(_url: URL, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) =>
					init?.signal?.addEventListener('abort', () =>
						reject(new DOMException('Aborted', 'AbortError'))
					)
				)
		);
		const client = new ZammadClient(
			'https://support.example.test',
			'token',
			fetcher as typeof fetch,
			5
		);
		await expect(client.health()).rejects.toMatchObject({
			error: { code: 'timeout', status: 504 }
		});
	});
});
