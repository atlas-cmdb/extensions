import {
	AtlasApiError,
	inboundJson,
	verifyHmacSignature,
	type FunctionContext,
	type InboundRequest,
	type InboundResponse
} from '@atlas-cmdb/extension-sdk/server';
import { UUID, invalidateAsset } from './tickets.js';

/**
 * Inbound API the Atlas package in Zammad calls, at `/api/v1/organizations/<org>/extensions/zammad/inbound/<endpoint>/<path>`
 * with an inbound token (Atlas checks it, the entitlement and the rate limit before this runs):
 *
 *   GET  ping                     { ok, organization: { id, name } }
 *   GET  asset-types              { types: [{ id, title }] }       (Atlas categories)
 *   GET  assets?ids=a,b           { assets: [Asset] }               (≤ 100, unknown and non-UUID ids left out)
 *   GET  assets/search?query=&type=&limit=   { assets: [Asset] }   (limit ≤ 100)
 *   POST webhooks/ticket-links    204; 401 on a bad X-Zammad-Signature
 *
 * Bad input is a 400 and an unknown path a 404; Atlas answers 401/403/429/502–504 itself.
 */

export type InboundCtx = Pick<FunctionContext, 'organization' | 'settings' | 'api' | 'atlasUrl'>;

/** An asset as the Zammad side shows and stores it. */
export type ContractAsset = {
	id: string;
	title: string;
	type: { id: string; title: string };
	status: string | null;
	url: string;
	attributes: { label: string; value: string }[];
};

type Field = { name?: string; label?: string; type?: string };
type Category = { id: string; name: string; /** ids of the category's ancestors and itself */ path?: string[]; title?: string; fields?: Field[]; state?: string };
type Asset = {
	id: string;
	name: string;
	state?: string;
	category_id: string;
	data?: Record<string, unknown> | null;
};
type Page<T> = { data: T[]; next_cursor: string | null };

const MAX_IDS = 100;
const MAX_ATTRIBUTES = 10;
const DEFAULT_LIMIT = 25;
// never shown outside Atlas
const HIDDEN_FIELD_TYPES = new Set(['password', 'hidden', 'file']);
const EVENTS = new Set(['asset.linked', 'asset.unlinked']);
const ORIGINS = new Set(['ui', 'api', 'ai']);

const error = (status: number, message: string) => inboundJson(status, { error: message });

class BadRequest extends Error {}

// categories change rarely and every asset answer needs them: keep them a minute
const CATEGORY_MS = 60_000;
const categoryCache = new Map<string, { at: number; value: Map<string, Category> }>();

export function clearCategoryCache() {
	categoryCache.clear();
}

async function categories(ctx: InboundCtx): Promise<Map<string, Category>> {
	const hit = categoryCache.get(ctx.organization.id);
	if (hit && Date.now() - hit.at < CATEGORY_MS) return hit.value;
	const value = new Map<string, Category>();
	let cursor: string | null = null;
	for (let page = 0; page < 50; page++) {
		const result: Page<Category> = await ctx.api.get<Page<Category>>('categories', { limit: 100, cursor });
		for (const category of result.data) if (category.state !== 'deleted') value.set(category.id, category);
		cursor = result.next_cursor;
		if (!cursor) break;
	}
	// "Office / Printers": names repeat across the tree
	for (const category of value.values())
		category.title =
			(category.path ?? []).flatMap((id) => value.get(id)?.name ?? []).join(' / ') || category.name;
	categoryCache.set(ctx.organization.id, { at: Date.now(), value });
	return value;
}

/** The contract's asset: plain field values with their labels, never secrets or structures. */
export function contractAsset(
	asset: Asset,
	category: Category | undefined,
	base: { atlasUrl: string; organizationId: string }
): ContractAsset {
	const attributes: ContractAsset['attributes'] = [];
	for (const field of category?.fields ?? []) {
		if (attributes.length >= MAX_ATTRIBUTES) break;
		if (!field?.name || HIDDEN_FIELD_TYPES.has(field.type ?? '')) continue;
		const value = asset.data?.[field.name];
		if (typeof value === 'string' ? !value.trim() : typeof value !== 'number' && typeof value !== 'boolean')
			continue;
		attributes.push({ label: field.label || field.name, value: String(value).slice(0, 500) });
	}
	return {
		id: asset.id,
		title: asset.name,
		type: { id: asset.category_id, title: category?.title ?? category?.name ?? '' },
		status: asset.state ? asset.state.toLowerCase() : null,
		url: `${base.atlasUrl}/dashboard/${encodeURIComponent(base.organizationId)}/assets/${encodeURIComponent(asset.id)}`,
		attributes
	};
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * `ids=a,b` and `ids=a&ids=b` (Atlas passes a repeated key as an array): deduped, ≤ 100.
 * Ids that are not UUIDs are left out like unknown ones, so one bad link (from another API
 * client) does not blank the other assets of a ticket.
 */
export function parseIds(value: string | string[] | undefined): string[] {
	const ids = [
		...new Set(
			(Array.isArray(value) ? value : [value ?? ''])
				.flatMap((part) => part.split(','))
				.map((id) => id.trim().toLowerCase())
				.filter(Boolean)
		)
	];
	if (ids.length === 0) throw new BadRequest('ids is required');
	return ids.filter((id) => UUID.test(id)).slice(0, MAX_IDS);
}

async function assetsByIds(ctx: InboundCtx, ids: string[]): Promise<ContractAsset[]> {
	const found: Asset[] = [];
	// the API has no id filter: get them one by one, a few at a time
	for (let start = 0; start < ids.length; start += 10)
		found.push(
			...(
				await Promise.all(
					ids.slice(start, start + 10).map((id) =>
						ctx.api.get<Asset>(`assets/${encodeURIComponent(id)}`).catch((reason) => {
							if (reason instanceof AtlasApiError && [400, 404].includes(reason.status)) return null;
							throw reason;
						})
					)
				)
			).filter((asset): asset is Asset => !!asset && asset.state !== 'DELETED')
		);
	const types = await categories(ctx);
	const base = { atlasUrl: ctx.atlasUrl, organizationId: ctx.organization.id };
	return found.map((asset) => contractAsset(asset, types.get(asset.category_id), base));
}

async function searchAssets(ctx: InboundCtx, query: InboundRequest['query']): Promise<ContractAsset[]> {
	const text = (one(query.query) ?? '').trim();
	const type = (one(query.type) ?? '').trim();
	const rawLimit = one(query.limit);
	if (text.length > 200) throw new BadRequest('query is longer than 200 characters');
	if (type && !UUID.test(type)) throw new BadRequest('type must be an asset type id');
	const limit = rawLimit === undefined || rawLimit === '' ? DEFAULT_LIMIT : Number(rawLimit);
	if (!Number.isInteger(limit) || limit < 1) throw new BadRequest('limit must be a positive integer');
	const page = await ctx.api.get<Page<Asset>>('assets', {
		q: text || undefined,
		category: type || undefined,
		limit: Math.min(limit, 100)
	});
	const types = await categories(ctx);
	const base = { atlasUrl: ctx.atlasUrl, organizationId: ctx.organization.id };
	return page.data.map((asset) => contractAsset(asset, types.get(asset.category_id), base));
}

async function organizationName(ctx: InboundCtx): Promise<string | null> {
	try {
		// `GET /organizations/<org>` (scope organization:read); the client's paths are below it
		const organization = await ctx.api.request<{ name?: string }>(
			'GET',
			`../${encodeURIComponent(ctx.organization.id)}`
		);
		return organization?.name ?? null;
	} catch (reason) {
		if (reason instanceof AtlasApiError && reason.status === 403) return null; // scope not approved yet
		throw reason;
	}
}

type TicketLinkEvent = { event: string; asset_id: string; origin: string };

/** Zammad says a link changed: drop the cached ticket list of that asset. */
function ticketLinks(ctx: InboundCtx, request: InboundRequest): InboundResponse {
	const secret = String(ctx.settings['webhook-secret'] ?? '');
	if (!verifyHmacSignature(request.body, secret, request.headers['x-zammad-signature'], 'sha256='))
		return error(401, 'invalid signature');
	let event: Partial<TicketLinkEvent>;
	try {
		event = JSON.parse(request.body ?? '');
	} catch {
		return error(400, 'the body is not JSON');
	}
	if (!event || typeof event !== 'object' || !EVENTS.has(String(event.event)))
		return error(400, 'event must be asset.linked or asset.unlinked');
	if (typeof event.asset_id !== 'string' || !UUID.test(event.asset_id))
		return error(400, 'asset_id must be an Atlas asset id');
	if (!ORIGINS.has(String(event.origin))) return error(400, 'origin must be ui, api or ai');
	// 'api' is the echo of a change Atlas made itself (and already took into account)
	if (event.origin !== 'api') invalidateAsset(ctx.organization.id, event.asset_id);
	return inboundJson(204, null);
}

export async function inbound(request: InboundRequest, ctx: InboundCtx): Promise<InboundResponse> {
	const path = (request.path ?? '').replace(/^\/+|\/+$/g, '');
	try {
		if (request.endpoint === 'ping' && path === '')
			return inboundJson(200, {
				ok: true,
				organization: { id: ctx.organization.id, name: await organizationName(ctx) }
			});
		if (request.endpoint === 'asset-types' && path === '')
			return inboundJson(200, {
				types: [...(await categories(ctx)).values()]
					.map((category) => ({ id: category.id, title: category.title ?? category.name }))
					.sort((a, b) => a.title.localeCompare(b.title))
			});
		if (request.endpoint === 'assets' && path === '')
			return inboundJson(200, { assets: await assetsByIds(ctx, parseIds(request.query.ids)) });
		if (request.endpoint === 'assets' && path === 'search')
			return inboundJson(200, { assets: await searchAssets(ctx, request.query) });
		if (request.endpoint === 'webhooks' && path === 'ticket-links' && request.method === 'POST')
			return ticketLinks(ctx, request);
		return error(404, 'unknown endpoint');
	} catch (reason) {
		if (reason instanceof BadRequest) return error(400, reason.message);
		if (reason instanceof AtlasApiError && reason.status === 400) return error(400, reason.message);
		throw reason;
	}
}
