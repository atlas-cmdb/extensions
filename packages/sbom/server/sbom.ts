import { AtlasApiError, ExtensionError, inboundJson, type AtlasClient, type InboundRequest } from '@atlas-cmdb/extension-sdk/server';
import { assetNames, inventory, MAX_ENTRIES, search, type Entry, type Found } from '@atlas-cmdb/discovery';
import { readSbom } from './cyclonedx.js';

export type Ctx = { api: AtlasClient; user?: { permissions: string[] } };
export type Imported = { at: string; count: number; application?: string; version?: string; via: 'upload' | 'pipeline' };
export type AssetView = { imported: Imported | null; entries: Entry[]; can_edit: boolean };

const PACKAGE = 'sbom';
const invalid = (message: string) => new ExtensionError(422, message);
const components = (ctx: Ctx) => inventory(ctx.api, 'components');
const sboms = (ctx: Ctx) => ctx.api.records<Imported>('sboms');
const word = (input: unknown, key: string, max = 200) => {
	const value = (input as Record<string, unknown> | null)?.[key];
	return typeof value === 'string' ? value.slice(0, max) : undefined;
};

async function assetOf(ctx: Ctx, id: string | undefined) {
	if (!id || !/^[\w-]{1,100}$/.test(id) || !(await assetNames(ctx.api, PACKAGE, [id])).has(id))
		throw new ExtensionError(404, 'The asset was not found');
	return id;
}

async function store(ctx: Ctx, asset: string, entries: Entry[], about: Omit<Imported, 'at' | 'count'>) {
	if (!entries.length) throw invalid('The document lists no components.');
	if (entries.length > MAX_ENTRIES) throw invalid(`An SBOM can have at most ${MAX_ENTRIES} components.`);
	await components(ctx).save(asset, entries);
	const count = (await components(ctx).of(asset)).length;
	await sboms(ctx).put(asset, { ...about, at: new Date().toISOString(), count });
	return count;
}

export async function find(ctx: Ctx, input: unknown): Promise<Found> {
	const lists = await components(ctx).all();
	return search(lists, await assetNames(ctx.api, PACKAGE, [...lists.keys()]), {
		text: word(input, 'text'),
		version: word(input, 'version')
	});
}

/** For MCP clients: the same, without what is only for the page. */
export async function findComponent(ctx: Ctx, input: unknown) {
	const name = word(input, 'name')?.trim();
	if (!name) throw invalid('name is required.');
	const { products, total } = await find(ctx, { text: name, version: word(input, 'version') });
	return { total, components: products.slice(0, 25) };
}

export async function asset(ctx: Ctx, input: unknown): Promise<AssetView> {
	const id = await assetOf(ctx, word(input, 'asset_id'));
	const [[imported], entries] = await Promise.all([
		sboms(ctx).list({ key: id }).then(({ data }) => data),
		components(ctx).of(id)
	]);
	return {
		imported: imported?.data ?? null,
		entries: imported ? entries : [],
		can_edit: !!ctx.user?.permissions.includes('content:edit')
	};
}

/** What the browser read from the file; `entries` are `[kind, name, version]`. */
export async function save(ctx: Ctx, input: unknown) {
	const id = await assetOf(ctx, word(input, 'asset_id'));
	const list = (input as { entries?: unknown }).entries;
	if (!Array.isArray(list)) throw invalid('entries is required.');
	const entries = list.map((entry): Entry => {
		if (!Array.isArray(entry) || entry.length !== 3 || entry.some((part) => typeof part !== 'string'))
			throw invalid('An entry is not valid.');
		const [kind, name, version] = entry as [string, string, string];
		return { name, version, kind: kind || undefined };
	});
	return {
		count: await store(ctx, id, entries, {
			application: word(input, 'application'),
			version: word(input, 'version'),
			via: 'upload'
		})
	};
}

export async function remove(ctx: Ctx, input: unknown) {
	const id = await assetOf(ctx, word(input, 'asset_id'));
	await components(ctx).remove(id);
	const [record] = (await sboms(ctx).list({ key: id })).data;
	if (record) await sboms(ctx).delete(record.id);
	return { ok: true };
}

/** `POST …/inbound/upload/<asset id>` with the document as body, from a build pipeline. */
export async function receive(ctx: Ctx, request: InboundRequest) {
	try {
		const id = await assetOf(ctx, request.path.split('/')[0]);
		let document: unknown;
		try {
			document = JSON.parse(request.body ?? '');
		} catch {
			throw invalid('The body is not JSON.');
		}
		let sbom;
		try {
			sbom = readSbom(document);
		} catch (error) {
			throw invalid((error as Error).message);
		}
		const { entries, application, version } = sbom;
		return inboundJson(200, { components: await store(ctx, id, entries, { application, version, via: 'pipeline' }) });
	} catch (error) {
		if (error instanceof ExtensionError || (error instanceof AtlasApiError && error.status < 500))
			return inboundJson(error.status, { error: error.message });
		throw error;
	}
}
