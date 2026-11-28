import { createHash } from 'node:crypto';
import { AtlasApiError, ExtensionError, type FunctionContext, type Member } from '@atlas-cmdb/extension-sdk/server';
import type {
	AssetTickets,
	AtlasMember,
	HealthResult,
	LinkedAsset,
	TicketView,
	UserMappingData,
	ZammadAtlasUser,
	ZammadPaginatedTickets,
	ZammadTicketSummary
} from '../ui/types.js';
import { ZammadClient, type ZammadSortOrder, type ZammadTicketSort } from './client.js';
import { agentFetcher, directFetcher } from './fetchers.js';

/** What the functions use of their context (tests pass a fake). */
export type Ctx = Pick<FunctionContext, 'organization' | 'settings' | 'api' | 'fetch' | 'atlasUrl' | 'file'>;

export const USER_MAPPINGS = 'user-mappings';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const TICKET_SORTS = new Set<ZammadTicketSort>(['state_id', 'number', 'owner_id', 'updated_at']);
const MAX_LINKED_ASSETS = 50;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const invalid = (message: string) => new ExtensionError(400, message);

export const route = (settings: Ctx['settings']): 'direct' | 'agent' =>
	settings.route === 'agent' ? 'agent' : 'direct';

/** The client for this organisation's settings: token over egress, or an agent with a credential. */
export function clientFor(ctx: Pick<Ctx, 'settings' | 'api' | 'fetch'>): ZammadClient {
	const url = String(ctx.settings.url ?? '').trim();
	if (!url) throw new ExtensionError(409, 'Zammad is not configured: enter its URL in the settings.');
	try {
		if (route(ctx.settings) === 'agent') {
			const tags = Array.isArray(ctx.settings['agent-tags']) ? ctx.settings['agent-tags'] : [];
			const credential = String(ctx.settings.credential ?? '').trim();
			return new ZammadClient(
				url,
				null,
				agentFetcher(ctx.api.agents, { tags, ...(credential ? { credential } : {}) })
			);
		}
		return new ZammadClient(url, String(ctx.settings.token ?? ''), directFetcher(ctx.fetch));
	} catch (error) {
		throw new ExtensionError(409, error instanceof Error ? error.message : 'Zammad is not configured.');
	}
}

// ---- user mappings (Zammad owner identifier → Atlas user)

export function normalizeZammadUserMappings(value: unknown): Record<string, string> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>)
			.filter(
				(entry): entry is [string, string] =>
					typeof entry[1] === 'string' && Boolean(entry[0].trim()) && Boolean(entry[1].trim())
			)
			.map(([zammadUserId, atlasUserId]) => [zammadUserId.trim(), atlasUserId.trim()])
	);
}

type MappingRecord = { zammad_user_id: string; atlas_user_id: string };

/** Record keys allow `[\w.:@/-]` only, and owners are free text: key by a hash, keep the value in data. */
export const mappingKey = (zammadUserId: string) =>
	`owner:${createHash('sha256').update(zammadUserId).digest('hex')}`;

export async function loadMappings(api: Ctx['api']): Promise<Record<string, string>> {
	const raw: Record<string, unknown> = {};
	let cursor: string | undefined;
	for (let page = 0; page < 20; page++) {
		const result = await api.records<MappingRecord>(USER_MAPPINGS).list({ limit: 100, cursor });
		for (const record of result.data) raw[String(record.data.zammad_user_id ?? '')] = record.data.atlas_user_id;
		if (!result.next_cursor) break;
		cursor = result.next_cursor;
	}
	return normalizeZammadUserMappings(raw);
}

const profile = (member: Member | AtlasMember): ZammadAtlasUser => ({
	id: member.id,
	given_name: member.given_name,
	family_name: member.family_name,
	email: member.email,
	profile_picture: member.picture
});

/** The mapped Atlas users on tickets and their articles (members of this organisation only). */
export function withAtlasUsers<T extends ZammadTicketSummary>(
	tickets: T[],
	mappings: Record<string, string>,
	members: (Member | AtlasMember)[]
): T[] {
	const usersById = new Map(members.map((member) => [member.id, member]));
	const user = (identifier?: string) => {
		const member = usersById.get(mappings[identifier ?? ''] ?? '');
		return member ? profile(member) : undefined;
	};
	return tickets.map((ticket) => {
		const atlasOwner = user(ticket.owner);
		const articles =
			'articles' in ticket && Array.isArray(ticket.articles)
				? ticket.articles.map((article: { created_by?: string }) => {
						const author = user(article.created_by);
						return author ? { ...article, atlas_created_by: author } : article;
					})
				: undefined;
		return {
			...ticket,
			...(atlasOwner ? { atlas_owner: atlasOwner } : {}),
			...(articles ? { articles } : {})
		} as T;
	});
}

async function withUsers<T extends ZammadTicketSummary>(ctx: Ctx, tickets: T[]): Promise<T[]> {
	const mappings = await loadMappings(ctx.api);
	if (Object.keys(mappings).length === 0) return tickets;
	return withAtlasUsers(tickets, mappings, await ctx.api.members());
}

const memberView = (member: Member): AtlasMember => ({
	id: member.id,
	given_name: member.given_name,
	family_name: member.family_name,
	email: member.email,
	picture: member.picture
});

export async function mappingData(ctx: Ctx): Promise<UserMappingData> {
	const [mappings, members] = await Promise.all([loadMappings(ctx.api), ctx.api.members()]);
	let owners: string[] = [];
	try {
		const tickets = await clientFor(ctx).tickets(ctx.organization.id, 1, 100);
		owners = tickets.items.map((ticket) => ticket.owner).filter((owner): owner is string => Boolean(owner));
	} catch {
		// Existing mappings and Atlas members remain manageable while Zammad is unavailable.
	}
	return {
		mappings,
		owners: [...new Set([...owners, ...Object.keys(mappings)])].sort((a, b) => a.localeCompare(b)),
		members: members
			.map(memberView)
			.sort(
				(a, b) =>
					(a.given_name ?? '').localeCompare(b.given_name ?? '') ||
					(a.family_name ?? '').localeCompare(b.family_name ?? '')
			)
	};
}

export async function setMapping(ctx: Ctx, input: unknown): Promise<UserMappingData> {
	const { zammad_user_id, atlas_user_id } = (input ?? {}) as Record<string, unknown>;
	const zammadUserId = String(zammad_user_id ?? '').trim();
	const atlasUserId = String(atlas_user_id ?? '').trim();
	if (!zammadUserId || zammadUserId.length > 255) throw invalid('Enter a valid Zammad user identifier.');
	const members = await ctx.api.members();
	if (!members.some((member) => member.id === atlasUserId))
		throw invalid('Select a user from this Atlas organization.');
	await ctx.api
		.records<MappingRecord>(USER_MAPPINGS)
		.put(mappingKey(zammadUserId), { zammad_user_id: zammadUserId, atlas_user_id: atlasUserId });
	return mappingData(ctx);
}

export async function deleteMapping(ctx: Ctx, input: unknown): Promise<UserMappingData> {
	const zammadUserId = String((input as Record<string, unknown>)?.zammad_user_id ?? '').trim();
	const records = ctx.api.records<MappingRecord>(USER_MAPPINGS);
	const { data } = await records.list({ key: mappingKey(zammadUserId) });
	for (const record of data) await records.delete(record.id);
	return mappingData(ctx);
}

// ---- tickets

const integer = (value: unknown, fallback: number) => {
	const number = value === undefined || value === null || value === '' ? fallback : Number(value);
	return Number.isFinite(number) ? Math.trunc(number) : fallback;
};

/** `tickets` (UI list and MCP `list_tickets`): search, sort and offset paging as the core page did. */
export async function listTickets(ctx: Ctx, input: unknown): Promise<ZammadPaginatedTickets> {
	const options = (input ?? {}) as Record<string, unknown>;
	const text = String(options.text ?? '').slice(0, 200);
	const limit = Math.min(100, Math.max(1, integer(options.limit, 25)));
	const offset = Math.max(0, integer(options.offset, 0));
	const sort = TICKET_SORTS.has(options.sort as ZammadTicketSort)
		? (options.sort as ZammadTicketSort)
		: 'updated_at';
	const order: ZammadSortOrder = options.order === 'asc' ? 'asc' : 'desc';
	const page = Math.floor(offset / limit) + 1;
	const result = await clientFor(ctx).tickets(ctx.organization.id, page, limit, text, sort, order);
	return { ...result, items: await withUsers(ctx, result.items) };
}

export function ticketId(value: unknown, message = 'Ticket not found.'): number {
	const id = Number(value);
	if (!Number.isSafeInteger(id) || id <= 0) throw new ExtensionError(404, message);
	return id;
}

export function assetId(value: unknown): string {
	const id = String(value ?? '').trim();
	if (!UUID.test(id)) throw invalid('asset_id must be an Atlas asset id.');
	return id.toLowerCase();
}

type ApiAsset = { id: string; name: string; state?: string };

/** The asset, or a 404 when it is not one of this organisation's. */
async function ensureAsset(api: Ctx['api'], id: string): Promise<ApiAsset> {
	try {
		const asset = await api.get<ApiAsset>(`assets/${encodeURIComponent(id)}`);
		if (asset.state !== 'DELETED') return asset;
	} catch (error) {
		if (!(error instanceof AtlasApiError) || ![400, 404].includes(error.status)) throw error;
	}
	throw new ExtensionError(404, 'Asset not found.');
}

/** Names of linked assets; unknown, foreign and deleted ones are left out. */
async function resolveAssets(api: Ctx['api'], ids: string[]): Promise<LinkedAsset[]> {
	const assets = await Promise.all(
		[...new Set(ids)]
			.filter((id) => UUID.test(id))
			.slice(0, MAX_LINKED_ASSETS)
			.map((id) => ensureAsset(api, id).then((asset) => ({ id: asset.id, name: asset.name }), () => null))
	);
	return assets.filter((asset): asset is LinkedAsset => asset !== null);
}

/** `ticket` (ticket page and MCP `get_ticket`): articles, mapped users and the linked assets. */
export async function ticketView(ctx: Ctx, input: unknown): Promise<TicketView> {
	const options = (input ?? {}) as Record<string, unknown>;
	const id = ticketId(options.ticket_id ?? options.id);
	const client = clientFor(ctx);
	const [ticket, packaged] = await Promise.all([
		client.ticket(ctx.organization.id, id),
		client.ticketAssetIds(id)
	]);
	const [withUser] = await withUsers(ctx, [ticket]);
	return {
		...withUser!,
		assets: await resolveAssets(ctx.api, packaged ?? ticket.linked_asset_ids),
		links_managed: packaged !== null
	};
}

// The reverse lookup is a search in Zammad per asset: keep answers briefly, and drop them when
// a link changes (here, or in Zammad through the ticket-links webhook).
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: AssetTickets }>();
const cacheKey = (organizationId: string, asset: string) => `${organizationId}|${asset.toLowerCase()}`;

export function invalidateAsset(organizationId: string, asset: string) {
	cache.delete(cacheKey(organizationId, asset));
}

export function clearTicketCache() {
	cache.clear();
}

/**
 * Tickets linked to an asset: from the Atlas package in Zammad, or, only when it is not
 * installed (404), the former `preferences.idoit.object_ids` search. A 401 or 403 is an error.
 */
export async function lookupAssetTickets(
	ctx: Pick<Ctx, 'organization' | 'settings' | 'api' | 'fetch'>,
	asset: string
): Promise<AssetTickets> {
	const key = cacheKey(ctx.organization.id, asset);
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
	const client = clientFor(ctx);
	const linked = await client.linkedTickets(ctx.organization.id, asset);
	const value: AssetTickets = linked
		? { tickets: linked, source: 'package' }
		: { tickets: await client.assetTickets(ctx.organization.id, asset), source: 'search' };
	cache.set(key, { at: Date.now(), value });
	if (cache.size > 1000) for (const [k, v] of cache) if (Date.now() - v.at >= CACHE_MS) cache.delete(k);
	return value;
}

/** `asset-tickets` (asset tab and MCP `list_asset_tickets`). */
export async function assetTickets(ctx: Ctx, input: unknown): Promise<AssetTickets> {
	const options = (input ?? {}) as Record<string, unknown>;
	const id = assetId(options.asset_id ?? options.assetId);
	await ensureAsset(ctx.api, id);
	const result = await lookupAssetTickets(ctx, id);
	return { ...result, tickets: await withUsers(ctx, result.tickets) };
}

export type LinkResult = { asset_ids: string[]; created?: boolean; assets: LinkedAsset[] };

const NO_PACKAGE =
	'Zammad has no Atlas package (or does not know this ticket), so links can only be changed in Zammad.';

/** `link-ticket` / `unlink-ticket`: change a link through the Atlas package in Zammad. */
export async function changeLink(ctx: Ctx, input: unknown, link: boolean): Promise<LinkResult> {
	const options = (input ?? {}) as Record<string, unknown>;
	const id = ticketId(options.ticket_id);
	const asset = assetId(options.asset_id);
	if (link) await ensureAsset(ctx.api, asset);
	const client = clientFor(ctx);
	const result = link ? await client.linkAsset(id, asset) : await client.unlinkAsset(id, asset);
	if (!result) throw new ExtensionError(409, NO_PACKAGE);
	invalidateAsset(ctx.organization.id, asset);
	return { ...result, assets: await resolveAssets(ctx.api, result.asset_ids) };
}

/** `find-assets`: assets to link to a ticket, by name or description. */
export async function findAssets(ctx: Ctx, input: unknown): Promise<LinkedAsset[]> {
	const text = String((input as Record<string, unknown>)?.text ?? '').trim().slice(0, 200);
	if (!text) return [];
	const page = await ctx.api.get<{ data: ApiAsset[] }>('assets', { q: text, limit: 10 });
	return page.data.map((asset) => ({ id: asset.id, name: asset.name }));
}

export async function health(ctx: Ctx): Promise<HealthResult> {
	const client = clientFor(ctx);
	const result = await client.health();
	let atlasPackage: boolean | null = null;
	try {
		atlasPackage = (await client.linkedTickets(ctx.organization.id, NIL_UUID)) !== null;
	} catch {
		// reported as unknown; the tab and the ticket page show the actual error
	}
	return { ...result, route: route(ctx.settings), atlas_package: atlasPackage };
}

function attachmentName(header: string | null, fallback: string): string {
	const star = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '');
	if (star)
		try {
			return decodeURIComponent(star[1]!);
		} catch {
			// fall through to the plain form
		}
	return /filename="?([^";]+)"?/i.exec(header ?? '')?.[1] ?? fallback;
}

/** `attachment`: the bytes of an article attachment as a file answer (`atlas.api.fileUrl`). */
export async function attachment(ctx: Ctx, input: unknown) {
	const options = (input ?? {}) as Record<string, unknown>;
	const ids = [options.ticketId, options.articleId, options.attachmentId].map((id) =>
		ticketId(id, 'Attachment not found.')
	);
	const response = await clientFor(ctx).attachment(ids[0]!, ids[1]!, ids[2]!);
	const declared = Number(response.headers.get('content-length') ?? '');
	if (Number.isFinite(declared) && declared > MAX_ATTACHMENT_BYTES)
		throw new ExtensionError(413, 'The attachment is larger than 25 MB.');
	const body = new Uint8Array(await response.arrayBuffer());
	if (body.length > MAX_ATTACHMENT_BYTES) throw new ExtensionError(413, 'The attachment is larger than 25 MB.');
	const given = typeof options.filename === 'string' ? options.filename.trim() : '';
	return ctx.file({
		contentType: response.headers.get('content-type') ?? 'application/octet-stream',
		filename:
			given || attachmentName(response.headers.get('content-disposition'), `attachment-${ids[2]}`),
		body
	});
}

// ---- calendar

export type CalendarEvent = {
	id: string;
	title: string;
	start: string;
	url?: string;
	kind: string;
	details: Record<string, string | null>;
};

const MAX_CALENDAR_PAGES = 20; // 2000 tickets, what Atlas takes from one source

/**
 * `calendar-tickets`: tickets created between `from` and `to` (core called it without a user).
 * Tickets come newest-updated first and a ticket is updated no earlier than it was created, so
 * paging stops at the first page that ends before `from`.
 */
export async function calendarTickets(
	ctx: Pick<Ctx, 'organization' | 'settings' | 'api' | 'fetch' | 'atlasUrl'>,
	input: unknown
): Promise<CalendarEvent[]> {
	const options = (input ?? {}) as Record<string, unknown>;
	const from = Date.parse(String(options.from ?? ''));
	const to = Date.parse(String(options.to ?? ''));
	if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw invalid('from and to must be dates.');
	const client = clientFor(ctx);
	const organization = ctx.organization.id;
	const atlas = /^https?:\/\//.test(ctx.atlasUrl) ? ctx.atlasUrl : '';
	const events: CalendarEvent[] = [];
	for (let page = 1; page <= MAX_CALENDAR_PAGES; page++) {
		const result = await client.tickets(organization, page, 100, '', 'updated_at', 'desc');
		for (const ticket of result.items) {
			const created = Date.parse(ticket.created_at);
			if (!Number.isFinite(created) || created < from || created > to) continue;
			events.push({
				id: String(ticket.id),
				title: ticket.title || `Ticket #${ticket.number}`,
				start: new Date(created).toISOString(),
				url: atlas
					? `${atlas}/dashboard/${encodeURIComponent(organization)}/x/zammad/tickets/${ticket.id}`
					: ticket.zammad_url,
				kind: 'ticket',
				details: {
					number: ticket.number,
					state: ticket.state,
					priority: ticket.priority,
					customer: ticket.customer ?? null,
					group: ticket.group ?? null,
					owner: ticket.owner ?? null
				}
			});
		}
		const last = result.items.at(-1);
		if (result.count < result.per_page || page * result.per_page >= result.total) break;
		if (last && Date.parse(last.updated_at) < from) break;
	}
	return events;
}
