import { createHash } from 'node:crypto';
import {
	AtlasApiError,
	type AtlasClient,
	type ChangeOp,
	type ExtensionRecord,
	type ReconcileItem
} from '@atlas-cmdb/extension-sdk/server';

/**
 * Keeps Atlas in step with what a source reports: items become assets through the reconcile API,
 * links become relations. What the engine wrote before is kept in two collections, `seen` and
 * `links` (both indexed on `source`), so a run changes only what is different, and never touches
 * relations people made themselves. Assets that disappear are left to the category's stale policy.
 */

export type Item = {
	/** identifies the item within its source, and stays the same between runs */
	ref: string;
	/** category id; items without one are not registered */
	category: string | undefined;
	name: string;
	state?: 'ACTIVE' | 'DEGRADED' | 'INACTIVE';
	identifiers?: Record<string, string>;
	/** the extension's own fields, without prefix */
	fields?: Record<string, string | number | boolean | string[] | null>;
};
export type Link = {
	from: string;
	to: string;
	type: string;
	/** tells several links of one type from the same item apart */
	key: string;
	properties?: Record<string, string | number | boolean>;
	/** the item needs only one of its links with this label (redundancy) */
	group?: string;
};
export type SyncContext = {
	api: AtlasClient;
	log: (message: string) => void;
};
type Seen = { source: string; ref: string; asset_id: string; state: string | null; gone: boolean };
type Linked = { source: string; from: string; to: string; type: string; key: string; properties: string };

const BATCH = 200;
const hash = (...parts: string[]) =>
	createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Atlas refused the content, not the request: a smaller part may still be fine. */
const refused = (error: unknown) =>
	error instanceof AtlasApiError && [400, 404, 409, 413, 422].includes(error.status);

/** Runs a batch; when Atlas refuses it, halves it until only the entries at fault are left out. */
export async function inParts<T>(
	entries: T[],
	run: (part: T[]) => Promise<void>,
	failed: (entry: T, error: unknown) => unknown
): Promise<void> {
	if (!entries.length) return;
	try {
		await run(entries);
	} catch (error) {
		if (!refused(error)) throw error;
		if (entries.length === 1) return void failed(entries[0]!, error);
		const half = Math.ceil(entries.length / 2);
		await inParts(entries.slice(0, half), run, failed);
		await inParts(entries.slice(half), run, failed);
	}
}

async function all<T>(api: AtlasClient, collection: string, source: string) {
	const rows: ExtensionRecord<T>[] = [];
	let cursor: string | undefined;
	do {
		const page = await api.records<T>(collection).list({ where: { source }, limit: 100, cursor });
		rows.push(...page.data);
		cursor = page.next_cursor ?? undefined;
	} while (cursor);
	return rows;
}

const chunks = <T>(list: T[], size: number) =>
	Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export type SyncResult = {
	created: number;
	updated: number;
	unchanged: number;
	/** matched more than one asset: waiting in the duplicates queue */
	ambiguous: number;
	/** still reported, but their asset was removed in Atlas */
	deleted: number;
	refused: number;
	linked: number;
	unlinked: number;
	/** asset id by item ref */
	assets: Map<string, string>;
};

/** The refs of what was registered from this source before. */
export const registered = async (api: AtlasClient, source: string) =>
	new Set((await all<Seen>(api, 'seen', source)).map(({ data }) => data.ref));

/** `items` and `links` are everything the source has; what is missing counts as gone. */
export async function sync(
	ctx: SyncContext,
	pkg: string,
	source: string,
	input: { items: Item[]; links: Link[] }
): Promise<SyncResult> {
	const { api, log } = ctx;
	const result: SyncResult = {
		created: 0,
		updated: 0,
		unchanged: 0,
		ambiguous: 0,
		deleted: 0,
		refused: 0,
		linked: 0,
		unlinked: 0,
		assets: new Map()
	};
	const problems = (what: string, error: unknown) => {
		result.refused++;
		if (result.refused <= 20) log(`${what}: ${message(error)}`);
		else if (result.refused === 21) log('More was refused; only the first 20 are listed');
	};

	const items = [
		...new Map(
			input.items.filter(({ category }) => category).map((item) => [item.ref, item] as const)
		).values()
	];
	// Atlas refuses values and identifiers a category has no field for
	const fields = new Map<string, Set<string>>();
	const lacking = new Set<string>();
	for (const category of new Set(items.map(({ category }) => category!)))
		fields.set(
			category,
			new Set(
				(
					await api.get<{ data: { name: string }[] }>(`categories/${encodeURIComponent(category)}/fields`)
				).data.map(({ name }) => name)
			)
		);
	const known = <T>(category: string, values: Record<string, T> = {}, prefix = '') => {
		const kept = Object.entries(values).filter(([key]) => fields.get(category)!.has(prefix + key));
		if (!prefix) for (const key of Object.keys(values)) if (!fields.get(category)!.has(key)) lacking.add(key);
		return kept.length ? Object.fromEntries(kept.map(([key, value]) => [prefix + key, value])) : undefined;
	};

	const seen = new Map((await all<Seen>(api, 'seen', source)).map((row) => [row.data.ref, row]));
	const recorded: { key: string; data: Seen }[] = [];
	for (const batch of chunks(items, BATCH)) {
		const prepared = batch.map((item) => {
			const before = seen.get(item.ref)?.data;
			const changed = before
				? before.gone || before.state !== (item.state ?? null)
				: !!item.state && item.state !== 'ACTIVE';
			const observation: ReconcileItem = {
				external_id: `${source}|${item.ref}`.slice(0, 500),
				category: item.category!,
				identifiers: known(item.category!, item.identifiers),
				create_name: item.name.slice(0, 500),
				// only when it changes, so a state people set (maintenance) stays
				...(item.state && changed ? { state: item.state } : {}),
				data: known(item.category!, item.fields, `${pkg}.`)
			};
			return { item, before, observation };
		});
		await inParts(
			prepared,
			async (part) => {
				const answer = await api.assets.reconcile(part.map(({ observation }) => observation));
				answer.items.forEach((outcome, index) => {
					const { item, before } = part[index]!;
					if (outcome.status === 'ambiguous') return void result.ambiguous++;
					if (outcome.status === 'deleted') return void result.deleted++;
					result[outcome.status]++;
					result.assets.set(item.ref, outcome.asset_id);
					const state = item.state ?? null;
					if (!before || before.gone || before.asset_id !== outcome.asset_id || before.state !== state)
						recorded.push({
							key: hash(source, item.ref),
							data: { source, ref: item.ref, asset_id: outcome.asset_id, state, gone: false }
						});
				});
			},
			({ item }, error) => problems(item.name, error)
		);
	}
	if (lacking.size)
		log(
			`Not every category has the fields ${[...lacking].join(' and ')}: ` +
				'without them, assets that were already there are not recognised'
		);
	const present = new Set(items.map(({ ref }) => ref));
	for (const { data } of seen.values())
		if (!present.has(data.ref) && !data.gone)
			recorded.push({ key: hash(source, data.ref), data: { ...data, gone: true } });
	await api.records<Seen>('seen').putMany(recorded);

	await syncLinks(ctx, source, input.links, present, result, problems);
	log(
		`${source}: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged assets; ` +
			`${result.linked} relations written, ${result.unlinked} removed` +
			(result.ambiguous ? `; ${result.ambiguous} match several assets, see Duplicates` : '') +
			(result.deleted ? `; ${result.deleted} were removed in Atlas and stay removed` : '')
	);
	return result;
}

async function syncLinks(
	{ api }: SyncContext,
	source: string,
	links: Link[],
	present: Set<string>,
	result: SyncResult,
	problems: (what: string, error: unknown) => void
) {
	const { assets } = result;
	const before = new Map((await all<Linked>(api, 'links', source)).map((row) => [row.key!, row]));
	const wanted = new Map<string, { link: Link; from: string; to: string; data: Linked }>();
	/** links whose items could not be placed now: what is there stays */
	const undecided = new Set<string>();
	for (const link of links) {
		const from = assets.get(link.from);
		const to = assets.get(link.to);
		const id = hash(source, link.from, link.type, link.key);
		if (!from || !to) {
			if (present.has(link.from) && present.has(link.to)) undecided.add(id);
			continue;
		}
		if (from === to) continue;
		wanted.set(id, {
			link,
			from,
			to,
			data: {
				source,
				from,
				to,
				type: link.type,
				key: link.key,
				properties: JSON.stringify(link.properties ?? {})
			}
		});
	}

	// a row without `to` is a relation that was removed
	const gone = [...before].filter(([id, { data }]) => data.to && !wanted.has(id) && !undecided.has(id));
	const moved = [...wanted].filter(([id, { data }]) => {
		const old = before.get(id)?.data;
		return !old || old.from !== data.from || old.to !== data.to || old.properties !== data.properties;
	});
	const remove = (data: Linked): ChangeOp => ({
		op: 'relation.delete',
		source: data.from,
		type: data.type,
		key: data.key,
		target: data.to
	});
	const store = api.records<Linked>('links');
	const removed: typeof gone = [];
	for (const batch of chunks(gone, BATCH))
		await inParts(
			batch,
			async (part) => {
				await api.changes({ label: `${source}: relations gone`, ops: part.map(([, row]) => remove(row.data)) });
				result.unlinked += part.length;
				removed.push(...part);
			},
			// the asset was deleted, and its relations with it
			(entry) => removed.push(entry)
		);
	await store.putMany(removed.map(([id, { data }]) => ({ key: id, data: { ...data, to: '' } })));
	for (const batch of chunks(moved, BATCH))
		await inParts(
			batch,
			async (part) => {
				await api.changes({
					label: `${source}: relations`,
					ops: part.flatMap(([id, { data, link }]): ChangeOp[] => {
						const old = before.get(id)?.data;
						return [
							...(old?.to && old.from !== data.from ? [remove(old)] : []),
							{
								op: 'relation.put',
								source: data.from,
								target: data.to,
								type: data.type,
								key: data.key,
								properties: link.properties ?? {}
							}
						];
					})
				});
				result.linked += part.length;
				await store.putMany(part.map(([id, { data }]) => ({ key: id, data })));
			},
			([, { link }], error) => problems(`${link.from} → ${link.to}`, error)
		);

	// redundancy: only for items whose links changed in this run
	const touched = new Set(moved.map(([, { from }]) => from));
	const groups = new Map<string, { source: string; type: string; label: string; keys: string[] }>();
	for (const { link, from } of wanted.values()) {
		if (!link.group || !touched.has(from)) continue;
		const id = `${from}|${link.type}|${link.group}`;
		const group = groups.get(id) ?? { source: from, type: link.type, label: link.group, keys: [] };
		group.keys.push(link.key);
		groups.set(id, group);
	}
	const redundant = [...groups.values()].filter(({ keys }) => keys.length > 1);
	for (const batch of chunks(redundant, BATCH))
		await inParts(
			batch,
			async (part) => {
				await api.changes({
					label: `${source}: redundancy`,
					ops: part.map(({ source, type, label, keys }) => ({
						op: 'group.put',
						source,
						type,
						label,
						min_healthy: 1,
						members: keys.map((key) => ({ key }))
					}))
				});
			},
			({ label }, error) => problems(label, error)
		);
}
