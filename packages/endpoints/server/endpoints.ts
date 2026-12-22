import { createHash } from 'node:crypto';
import {
	AtlasApiError,
	ExtensionError,
	inboundJson,
	type AtlasClient,
	type InboundRequest,
	type JobContext
} from '@atlas-cmdb/extension-sdk/server';
import {
	assetNames,
	defined,
	eachSource,
	inventory,
	list,
	search as searchIn,
	sync,
	text,
	type Entry,
	type Found
} from '@atlas-cmdb/discovery';
import { intune } from './intune.js';
import { readReport } from './osquery.js';
import type { AssetView, Endpoint } from './types.js';

export type Ctx = { api: AtlasClient };
type Report = Omit<Endpoint, 'software'> & { at: string };
type Seen = { source: string; ref: string; asset_id: string; gone: boolean };
type Page<T> = { data: { id: string; key: string | null; data: T }[]; next_cursor: string | null };

const PACKAGE = 'endpoints';
const DAY = 86_400_000;
const software = ({ api }: Ctx) => inventory(api, 'software');
const reports = ({ api }: Ctx) => api.records<Report>('reports');
const ownerOf = (source: string, ref: string) => `${source}|${ref}`;
const keyOf = (ref: string) => createHash('sha256').update(ref).digest('hex').slice(0, 40);

async function all<T>(read: (cursor?: string) => Promise<Page<T>>) {
	const rows: Page<T>['data'] = [];
	let cursor: string | undefined;
	do {
		const page = await read(cursor);
		rows.push(...page.data);
		cursor = page.next_cursor ?? undefined;
	} while (cursor);
	return rows;
}

/** Endpoints and their assets, without those that are gone. */
const registered = async (ctx: Ctx, asset?: string) =>
	(await all((cursor) => ctx.api.records<Seen>('seen').list({ limit: 100, cursor })))
		.map(({ data }) => data)
		.filter(({ gone, asset_id }) => !gone && (!asset || asset_id === asset));

export async function search(ctx: Ctx, input: unknown): Promise<Found> {
	const query = (input ?? {}) as { text?: unknown; version?: unknown };
	const word = (value: unknown) => (typeof value === 'string' ? value.slice(0, 200) : undefined);
	const [lists, endpoints] = await Promise.all([software(ctx).all(), registered(ctx)]);
	// one asset may be known to both sources
	const byAsset = new Map<string, Entry[]>();
	for (const { source, ref, asset_id } of endpoints) {
		const entries = lists.get(ownerOf(source, ref));
		if (entries) byAsset.set(asset_id, (byAsset.get(asset_id) ?? []).concat(entries));
	}
	return searchIn(byAsset, await assetNames(ctx.api, PACKAGE, [...byAsset.keys()]), {
		text: word(query.text),
		version: word(query.version)
	});
}

export async function asset(ctx: Ctx, input: unknown): Promise<AssetView> {
	const id = (input as { asset_id?: unknown } | null)?.asset_id;
	if (typeof id !== 'string' || !(await assetNames(ctx.api, PACKAGE, [id])).has(id))
		throw new ExtensionError(404, 'The asset was not found');
	const found = new Map<string, Entry>();
	for (const { source, ref } of await registered(ctx, id))
		for (const entry of await software(ctx).of(ownerOf(source, ref))) found.set(`${entry.name}\t${entry.version}`, entry);
	return { entries: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** `POST …/inbound/osquery`: kept until the job registers it. */
export async function report(ctx: Ctx, request: InboundRequest) {
	try {
		let input: unknown;
		try {
			input = JSON.parse(request.body ?? '');
		} catch {
			throw new ExtensionError(422, 'The body is not JSON.');
		}
		const { software: entries, ...endpoint } = readReport(input);
		await software(ctx).save(ownerOf('osquery', endpoint.ref), entries!);
		await reports(ctx).put(keyOf(endpoint.ref), { ...endpoint, at: new Date().toISOString() });
		return inboundJson(202, { software: entries!.length });
	} catch (error) {
		if (error instanceof ExtensionError || (error instanceof AtlasApiError && error.status < 500))
			return inboundJson(error.status, { error: error.message });
		throw error;
	}
}

/** Which of the names to track are installed. They are kept as entered, without the asterisk. */
export function licensed(patterns: string[], entries: Entry[]): string[] {
	return patterns.flatMap((pattern) => {
		const like = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[^\w\s]/g, '\\$&')).join('.*')}$`, 'i');
		const name = pattern.replaceAll('*', '').trim();
		return name && entries.some((entry) => like.test(entry.name)) ? [name] : [];
	});
}

async function register(ctx: JobContext, source: string, endpoints: Endpoint[]) {
	const tracked = list(ctx.settings, 'tracked-software');
	return sync(ctx, PACKAGE, source, {
		items: endpoints.map((endpoint) => ({
			ref: endpoint.ref,
			name: endpoint.name,
			category: text(ctx.settings, 'endpoint-category'),
			identifiers: defined({ serial_number: endpoint.serial, mac_address: endpoint.mac }),
			fields: {
				model: endpoint.model ?? null,
				operating_system: endpoint.os ?? null,
				...(endpoint.software ? { licensed_software: licensed(tracked, endpoint.software) } : {})
			}
		})),
		links: []
	});
}

export async function collect(ctx: JobContext) {
	const total = { endpoints: 0 };
	const fromIntune = async () => {
		const endpoints = await intune(ctx);
		for (const { ref, software: entries } of endpoints)
			if (entries) await software(ctx).save(ownerOf('intune', ref), entries);
		await register(ctx, 'intune', endpoints);
		total.endpoints += endpoints.length;
	};
	const fromReports = async () => {
		const days = Number(ctx.settings['forget-days']) || 30;
		const rows = await all((cursor) => reports(ctx).list({ limit: 100, cursor }));
		const recent = rows.filter(({ data }) => Date.now() - Date.parse(data.at) < days * DAY);
		const lists = recent.length ? await software(ctx).all() : new Map<string, Entry[]>();
		await register(
			ctx,
			'osquery',
			recent.map(({ data }) => ({ ...data, software: lists.get(ownerOf('osquery', data.ref)) }))
		);
		for (const row of rows)
			if (!recent.includes(row)) {
				await software(ctx).remove(ownerOf('osquery', row.data.ref));
				await reports(ctx).delete(row.id);
			}
		total.endpoints += recent.length;
	};
	const sources: [string, () => Promise<void>][] = [
		...(text(ctx.settings, 'tenant-id') ? [['Intune', fromIntune] as [string, () => Promise<void>]] : []),
		['osquery', fromReports]
	];
	let failed: unknown;
	await eachSource(sources, ([name]) => name, ctx.log, async ([, run]) => {
		try {
			await run();
		} catch (error) {
			failed ??= error;
			throw error;
		}
	});
	// osquery without reports always succeeds, and would hide that Intune does not work
	if (failed) throw failed;
	return total;
}
