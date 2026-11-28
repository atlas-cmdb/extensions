import type {
	ZammadArticle,
	ZammadHealth,
	ZammadPaginatedTickets,
	ZammadTicketDetail,
	ZammadTicketSummary,
	ZammadUpstreamError,
	ZammadUpstreamErrorCode
} from '../ui/types.js';

/**
 * Zammad REST client, ported from core's add-on. The fetcher is injected: `ctx.fetch` through
 * the egress gateway (direct) or an Atlas agent's `http.request` (agent), see fetchers.ts.
 */

export const ZAMMAD_TIMEOUT_MS = 10_000;

export class ZammadError extends Error {
	constructor(public readonly error: ZammadUpstreamError) {
		super(error.message);
		this.name = 'ZammadError';
	}
}

export function normalizeZammadBaseUrl(input: string): string {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		throw new Error('Enter a valid Zammad URL.');
	}
	if (url.protocol !== 'https:') throw new Error('Zammad must use HTTPS.');
	if (url.username || url.password) throw new Error('Zammad URL must not contain credentials.');
	url.hash = '';
	url.search = '';
	url.pathname = url.pathname.replace(/\/+$/, '');
	return url.toString().replace(/\/$/, '');
}

function scalarName(value: unknown): string | undefined {
	if (typeof value === 'string' || typeof value === 'number') return String(value);
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return scalarName(record.name ?? record.fullname ?? record.login ?? record.email);
	}
}

function values(input: unknown): string[] {
	if (Array.isArray(input)) return input.flatMap(values);
	if (typeof input === 'string') {
		try {
			const parsed = JSON.parse(input);
			if (parsed !== input) return values(parsed);
		} catch {
			// A plain string is the common case.
		}
		return input.split(/[\s,;]+/).filter(Boolean);
	}
	return [];
}

export function extractIdoitAssetIds(preferences: unknown, organizationId: string): string[] {
	if (!preferences || typeof preferences !== 'object') return [];
	const record = preferences as Record<string, unknown>;
	const idoit = record.idoit;
	const raw =
		(idoit && typeof idoit === 'object'
			? (idoit as Record<string, unknown>).object_ids
			: undefined) ?? record['idoit.object_ids'];
	const suffix = `@${organizationId}`;
	return [
		...new Set(
			values(raw)
				.filter((value) => value.endsWith(suffix))
				.map((value) => value.slice(0, -suffix.length))
				.filter(Boolean)
		)
	];
}

function requestError(status: number, retryAfter?: string | null): ZammadError {
	let code: ZammadUpstreamErrorCode = 'upstream';
	let message = 'Zammad could not complete the request.';
	if (status === 401) [code, message] = ['authentication', 'Zammad authentication failed.'];
	else if (status === 403)
		[code, message] = ['permission', 'The Zammad token lacks ticket access.'];
	else if (status === 404) [code, message] = ['not_found', 'The Zammad resource was not found.'];
	else if (status === 429) [code, message] = ['rate_limit', 'Zammad rate limit reached.'];
	return new ZammadError({
		code,
		message,
		status: status === 429 ? 429 : status >= 500 ? 502 : status,
		...(retryAfter && Number.isFinite(Number(retryAfter))
			? { retry_after: Number(retryAfter) }
			: {})
	});
}

type Fetch = typeof fetch;

export type ZammadTicketSort = 'state_id' | 'number' | 'owner_id' | 'updated_at';
export type ZammadSortOrder = 'asc' | 'desc';

/** What the Atlas package in Zammad answers for a ticket's links. */
export type ZammadTicketLinks = { asset_ids: string[]; created?: boolean };

/** Base path of the Atlas package in Zammad (atlas-cmdb's Zammad add-on). */
export const INTEGRATION_PATH = 'integration/atlas';
const MAX_LINKED_TICKETS = 100;

export class ZammadClient {
	readonly baseUrl: string;
	readonly #token: string | null;
	/**
	 * `token` null: the fetcher authenticates (an agent credential), the client sends no
	 * Authorization header itself.
	 */
	constructor(
		baseUrl: string,
		token: string | null,
		private readonly fetcher: Fetch = fetch,
		private readonly timeoutMs = ZAMMAD_TIMEOUT_MS
	) {
		this.baseUrl = normalizeZammadBaseUrl(baseUrl);
		if (token !== null && !token.trim()) throw new Error('Zammad API token is required.');
		this.#token = token;
	}

	private headers(accept: string, json = false): Record<string, string> {
		return {
			Accept: accept,
			...(json ? { 'Content-Type': 'application/json' } : {}),
			...(this.#token !== null ? { Authorization: `Token token=${this.#token}` } : {})
		};
	}

	private async request(
		method: string,
		path: string,
		query?: Record<string, string | number | boolean>,
		body?: unknown
	): Promise<{ data: any; response: Response }> {
		const url = new URL(`${this.baseUrl}/api/v1/${path.replace(/^\/+/, '')}`);
		for (const [key, value] of Object.entries(query ?? {}))
			url.searchParams.set(key, String(value));
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
		try {
			const response = await this.fetcher(url, {
				...(method !== 'GET' ? { method } : {}),
				headers: this.headers('application/json', body !== undefined),
				...(body !== undefined ? { body: JSON.stringify(body) } : {}),
				signal: controller.signal
			});
			if (!response.ok) throw requestError(response.status, response.headers.get('retry-after'));
			if (response.status === 204) return { data: null, response };
			try {
				return { data: await response.json(), response };
			} catch {
				throw new ZammadError({
					code: 'invalid_response',
					message: 'Zammad returned invalid JSON.',
					status: 502
				});
			}
		} catch (error) {
			if (error instanceof ZammadError) throw error;
			if (controller.signal.aborted)
				throw new ZammadError({
					code: 'timeout',
					message: 'Zammad did not respond in time.',
					status: 504
				});
			throw new ZammadError({ code: 'upstream', message: 'Zammad is unavailable.', status: 502 });
		} finally {
			clearTimeout(timeout);
		}
	}

	private get(path: string, query?: Record<string, string | number | boolean>) {
		return this.request('GET', path, query);
	}

	private summary(ticket: Record<string, any>, organizationId: string): ZammadTicketSummary {
		return {
			id: Number(ticket.id),
			number: String(ticket.number ?? ticket.id ?? ''),
			title: String(ticket.title ?? ''),
			state: scalarName(ticket.state) ?? scalarName(ticket.state_id) ?? 'Unknown',
			priority: scalarName(ticket.priority) ?? scalarName(ticket.priority_id) ?? 'Unknown',
			group: scalarName(ticket.group) ?? scalarName(ticket.group_id),
			owner: scalarName(ticket.owner) ?? scalarName(ticket.owner_id),
			customer: scalarName(ticket.customer) ?? scalarName(ticket.customer_id),
			created_at: String(ticket.created_at ?? ''),
			updated_at: String(ticket.updated_at ?? ''),
			linked_asset_ids: extractIdoitAssetIds(ticket.preferences, organizationId),
			zammad_url: `${this.baseUrl}/#ticket/zoom/${ticket.id}`
		};
	}

	async tickets(
		organizationId: string,
		page = 1,
		perPage = 25,
		query = '',
		sortBy: ZammadTicketSort = 'updated_at',
		orderBy: ZammadSortOrder = 'desc'
	): Promise<ZammadPaginatedTickets> {
		page = Math.max(1, Math.trunc(page));
		perPage = Math.min(100, Math.max(1, Math.trunc(perPage)));
		const search = query.trim() || '*';
		const { data, response } = await this.get('tickets/search', {
			query: search,
			page,
			per_page: perPage,
			expand: true,
			sort_by: sortBy,
			order_by: orderBy
		});
		const raw = Array.isArray(data) ? data : Array.isArray(data?.tickets) ? data.tickets : [];
		const total = Number(
			response.headers.get('x-total-count') ?? data?.total_count ?? data?.total ?? raw.length
		);
		return {
			items: raw.map((ticket: Record<string, any>) => this.summary(ticket, organizationId)),
			page,
			per_page: perPage,
			count: raw.length,
			total: Number.isFinite(total) ? total : raw.length
		};
	}

	/** The former reverse lookup: an exact search on the i-doit style `preferences` reference. */
	async assetTickets(organizationId: string, assetId: string): Promise<ZammadTicketSummary[]> {
		const query = `preferences.idoit.object_ids:\"${assetId}@${organizationId}\"`;
		const matches: ZammadTicketSummary[] = [];
		let page = 1;
		while (true) {
			const result = await this.tickets(organizationId, page, 100, query);
			matches.push(...result.items.filter((ticket) => ticket.linked_asset_ids.includes(assetId)));
			if (result.count < result.per_page || page * result.per_page >= result.total) break;
			page++;
		}
		return matches;
	}

	async allTickets(organizationId: string): Promise<ZammadTicketSummary[]> {
		const tickets: ZammadTicketSummary[] = [];
		let page = 1;
		while (true) {
			const result = await this.tickets(organizationId, page, 100);
			tickets.push(...result.items);
			if (result.count < result.per_page || page * result.per_page >= result.total) break;
			page++;
		}
		return tickets;
	}

	async ticket(organizationId: string, id: number): Promise<ZammadTicketDetail> {
		const [{ data: ticket }, { data: articles }] = await Promise.all([
			this.get(`tickets/${id}`, { expand: true }),
			this.get(`ticket_articles/by_ticket/${id}`, { expand: true })
		]);
		const summary = this.summary(ticket, organizationId);
		const normalizedArticles: ZammadArticle[] = (Array.isArray(articles) ? articles : []).map(
			(article: Record<string, any>) => ({
				id: Number(article.id),
				subject: scalarName(article.subject),
				body: String(article.body ?? ''),
				content_type: String(article.content_type ?? 'text/plain'),
				from: scalarName(article.from),
				to: scalarName(article.to),
				cc: scalarName(article.cc),
				internal: Boolean(article.internal),
				created_at: String(article.created_at ?? ''),
				created_by: scalarName(article.created_by ?? article.created_by_id),
				attachments: (Array.isArray(article.attachments) ? article.attachments : []).map(
					(attachment: Record<string, any>) => ({
						id: Number(attachment.id) || undefined,
						filename: String(attachment.filename ?? attachment.name ?? 'Attachment'),
						size: Number(attachment.size) || undefined,
						mime_type: scalarName(
							attachment.preferences?.['Content-Type'] ?? attachment.content_type
						)
					})
				)
			})
		);
		normalizedArticles.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
		return { ...summary, articles: normalizedArticles };
	}

	async attachment(ticketId: number, articleId: number, attachmentId: number): Promise<Response> {
		if (![ticketId, articleId, attachmentId].every((id) => Number.isSafeInteger(id) && id > 0))
			throw requestError(404);

		const url = new URL(
			`${this.baseUrl}/api/v1/ticket_attachment/${ticketId}/${articleId}/${attachmentId}`
		);
		url.searchParams.set('view', 'inline');
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
		try {
			const response = await this.fetcher(url, {
				headers: this.headers('*/*'),
				signal: controller.signal
			});
			if (!response.ok) throw requestError(response.status, response.headers.get('retry-after'));
			return response;
		} catch (error) {
			if (error instanceof ZammadError) throw error;
			if (controller.signal.aborted)
				throw new ZammadError({
					code: 'timeout',
					message: 'Zammad did not respond in time.',
					status: 504
				});
			throw new ZammadError({ code: 'upstream', message: 'Zammad is unavailable.', status: 502 });
		} finally {
			clearTimeout(timeout);
		}
	}

	async health(): Promise<ZammadHealth> {
		await this.get('users/me');
		await this.get('tickets/search', { query: '*', page: 1, per_page: 1 });
		return { ok: true, message: 'Connected to Zammad with ticket access.' };
	}

	// ---- the Atlas package in Zammad (`/api/v1/integration/atlas/…`)

	/**
	 * A call to the Atlas package: null on 404 (the package is not installed); a 403 means the
	 * package refused this token, which is a configuration problem rather than missing access.
	 */
	private async integration(
		method: string,
		path: string,
		body?: unknown
	): Promise<{ data: any; status: number } | null> {
		try {
			const { data, response } = await this.request(
				method,
				`${INTEGRATION_PATH}/${path}`,
				undefined,
				body
			);
			return { data, status: response.status };
		} catch (error) {
			if (error instanceof ZammadError && error.error.status === 404) return null;
			if (error instanceof ZammadError && error.error.status === 403)
				throw new ZammadError({
					code: 'permission',
					message:
						'Zammad refused the Atlas integration request: check the Atlas package configuration and the token’s permissions in Zammad.',
					status: 403
				});
			throw error;
		}
	}

	/**
	 * Tickets the Atlas package links to an asset, or null when the package is not installed.
	 * It answers ticket summaries or ids (bare, or as `{ tickets }` / `{ ticket_ids }`); ids
	 * are loaded one by one.
	 */
	async linkedTickets(organizationId: string, assetId: string): Promise<ZammadTicketSummary[] | null> {
		const answer = await this.integration('GET', `assets/${encodeURIComponent(assetId)}/tickets`);
		if (answer === null) return null;
		const { data } = answer;
		const entries: unknown[] = (
			Array.isArray(data)
				? data
				: Array.isArray(data?.tickets)
					? data.tickets
					: Array.isArray(data?.ticket_ids)
						? data.ticket_ids
						: []
		).slice(0, MAX_LINKED_TICKETS);
		const tickets = await Promise.all(
			entries.map(async (entry): Promise<ZammadTicketSummary | null> => {
				const record =
					entry && typeof entry === 'object' ? (entry as Record<string, any>) : { id: entry };
				const id = Number(record.id);
				if (!Number.isSafeInteger(id) || id <= 0) return null;
				let ticket = record;
				if (record.title === undefined)
					try {
						ticket = (await this.get(`tickets/${id}`, { expand: true })).data;
					} catch (error) {
						// a linked ticket this token cannot see (or that is gone) is left out
						if (error instanceof ZammadError && [403, 404].includes(error.error.status)) return null;
						throw error;
					}
				const summary = this.summary(ticket, organizationId);
				const ids = Array.isArray(record.asset_ids) ? record.asset_ids.map(String) : [];
				summary.linked_asset_ids = [...new Set([...summary.linked_asset_ids, ...ids, assetId])];
				return summary;
			})
		);
		const seen = new Set<number>();
		return tickets.filter((ticket): ticket is ZammadTicketSummary => {
			if (!ticket || seen.has(ticket.id)) return false;
			seen.add(ticket.id);
			return true;
		});
	}

	/** Asset ids the Atlas package links to a ticket, or null when it is not installed. */
	async ticketAssetIds(ticketId: number): Promise<string[] | null> {
		const answer = await this.integration('GET', `tickets/${ticketId}/assets`);
		return answer === null ? null : assetIdsOf(answer.data);
	}

	/** Link an asset (the package answers 201 when created, 200 when it existed); null: no package. */
	async linkAsset(ticketId: number, assetId: string): Promise<ZammadTicketLinks | null> {
		const answer = await this.integration('POST', `tickets/${ticketId}/assets`, {
			asset_id: assetId
		});
		return answer === null
			? null
			: { asset_ids: assetIdsOf(answer.data), created: answer.status === 201 };
	}

	/** Unlink an asset (always 200 at the package); null: no package. */
	async unlinkAsset(ticketId: number, assetId: string): Promise<ZammadTicketLinks | null> {
		const answer = await this.integration(
			'DELETE',
			`tickets/${ticketId}/assets/${encodeURIComponent(assetId)}`
		);
		return answer === null ? null : { asset_ids: assetIdsOf(answer.data) };
	}
}

const assetIdsOf = (data: any): string[] =>
	Array.isArray(data?.asset_ids) ? data.asset_ids.map(String) : [];
