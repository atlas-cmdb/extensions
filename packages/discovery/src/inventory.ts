import { createHash } from 'node:crypto';
import type { AtlasClient, ExtensionRecord } from '@atlas-cmdb/extension-sdk/server';

/**
 * What is installed or used where: software on endpoints, components of applications. Each owner
 * has its list in one or a few records, so thousands of names cost a handful of reads.
 */

export type Entry = { name: string; version: string; kind?: string };
type Part = { owner: string; part: number; digest: string; entries: string[] };

/** Below the 64 KB a record may hold. */
const PART_BYTES = 48_000;
/** Below the 1 MB a request may hold. */
const PARTS_AT_ONCE = 15;
export const MAX_ENTRIES = 20_000;

const clean = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);
const pack = ({ kind = '', name, version }: Entry) => [clean(kind, 40), clean(name, 200), clean(version, 100)].join('\t');
const unpack = (line: string): Entry => {
	const [kind, name, version] = line.split('\t');
	return { name: name!, version: version!, ...(kind ? { kind } : {}) };
};
const keyOf = (owner: string, part: number) =>
	`${createHash('sha256').update(owner).digest('hex').slice(0, 40)}:${part}`;

export function inventory(api: AtlasClient, collection: string) {
	const store = api.records<Part>(collection);
	const parts = async (owner?: string) => {
		const rows: ExtensionRecord<Part>[] = [];
		let cursor: string | undefined;
		do {
			const page = await store.list({ ...(owner ? { where: { owner } } : {}), limit: 100, cursor });
			rows.push(...page.data);
			cursor = page.next_cursor ?? undefined;
		} while (cursor);
		return rows;
	};
	return {
		/** Replaces what an owner has. Answers how many entries that are, or null when nothing changed. */
		async save(owner: string, entries: Entry[]): Promise<number | null> {
			const lines = [...new Set(entries.filter(({ name }) => name.trim()).map(pack))].sort().slice(0, MAX_ENTRIES);
			const digest = createHash('sha256').update(lines.join('\n')).digest('hex');
			const before = await parts(owner);
			const groups: string[][] = [[]];
			let size = 0;
			for (const line of lines) {
				const bytes = Buffer.byteLength(JSON.stringify(line)) + 1;
				if (size + bytes > PART_BYTES) {
					groups.push([]);
					size = 0;
				}
				groups.at(-1)!.push(line);
				size += bytes;
			}
			if (before.length === groups.length && before.every(({ data }) => data.digest === digest)) return null;
			const records = groups.map((list, part) => ({
				key: keyOf(owner, part),
				data: { owner, part, digest, entries: list }
			}));
			for (let start = 0; start < records.length; start += PARTS_AT_ONCE)
				await store.putMany(records.slice(start, start + PARTS_AT_ONCE));
			for (const { id, data } of before) if (data.part >= groups.length) await store.delete(id);
			return lines.length;
		},
		async remove(owner: string) {
			for (const { id } of await parts(owner)) await store.delete(id);
		},
		async of(owner: string): Promise<Entry[]> {
			return (await parts(owner))
				.sort((a, b) => a.data.part - b.data.part)
				.flatMap(({ data }) => data.entries.map(unpack));
		},
		async all(): Promise<Map<string, Entry[]>> {
			const found = new Map<string, Entry[]>();
			for (const { data } of await parts())
				found.set(data.owner, (found.get(data.owner) ?? []).concat(data.entries.map(unpack)));
			return found;
		}
	};
}

export type Product = {
	name: string;
	kind?: string;
	/** on how many assets, whatever the version */
	count: number;
	versions: { version: string; count: number; assets: { id: string; name: string }[] }[];
};
export type Found = { products: Product[]; total: number; owners: number };

const MAX_PRODUCTS = 100;
const MAX_ASSETS = 200;
const newestFirst = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });

/** Products whose name contains `text`, most used first; `version` matches its beginning. */
export function search(
	lists: Map<string, Entry[]>,
	names: Map<string, string>,
	query: { text?: string; version?: string }
): Found {
	const text = query.text?.trim().toLowerCase() ?? '';
	const version = query.version?.trim().toLowerCase() ?? '';
	const matches = (value: string) =>
		!version || value.toLowerCase() === version || new RegExp(`^${version.replace(/[^\w]/g, '\\$&')}(?![0-9])`).test(value.toLowerCase());
	const products = new Map<string, { name: string; kind?: string; assets: Set<string>; versions: Map<string, Set<string>> }>();
	for (const [asset, entries] of lists) {
		if (!names.has(asset)) continue;
		for (const entry of entries) {
			if (!entry.name.toLowerCase().includes(text) || !matches(entry.version)) continue;
			const key = `${entry.kind ?? ''}\t${entry.name.toLowerCase()}`;
			const product = products.get(key) ?? { name: entry.name, kind: entry.kind, assets: new Set(), versions: new Map() };
			product.assets.add(asset);
			product.versions.set(entry.version, (product.versions.get(entry.version) ?? new Set()).add(asset));
			products.set(key, product);
		}
	}
	const exact = (name: string) => Number(name.toLowerCase() === text || name.toLowerCase().endsWith(`/${text}`));
	return {
		owners: [...lists.keys()].filter((asset) => names.has(asset)).length,
		total: products.size,
		products: [...products.values()]
			.sort((a, b) => exact(b.name) - exact(a.name) || b.assets.size - a.assets.size || a.name.localeCompare(b.name))
			.slice(0, MAX_PRODUCTS)
			.map(({ name, kind, assets, versions }) => ({
				name,
				kind,
				count: assets.size,
				versions: [...versions]
					.sort(([a], [b]) => newestFirst(a, b))
					.map(([value, found]) => ({
						version: value,
						count: found.size,
						assets: [...found]
							.slice(0, MAX_ASSETS)
							.map((id) => ({ id, name: names.get(id)! }))
							.sort((a, b) => a.name.localeCompare(b.name))
					}))
			}))
	};
}

/** Names of the assets the caller may see, by id. */
export async function assetNames(api: AtlasClient, pkg: string, ids: string[]) {
	const names = new Map<string, string>();
	for (let start = 0; start < ids.length; start += 5000)
		for (const { id, name } of (await api.packageData(pkg, { ids: ids.slice(start, start + 5000), relations: false })).assets)
			names.set(id, name);
	return names;
}
