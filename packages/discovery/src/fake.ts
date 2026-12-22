import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { AtlasApiError, type AtlasClient } from '@atlas-cmdb/extension-sdk/server';

/** Atlas in memory for the tests of discovery extensions. */
export function fakeAtlas(options: {
	/** categories the package is switched on for, which gives them the fields of its manifest */
	switched?: string[];
	/** other fields every category has */
	identifiers?: string[];
 agent?: (action: string, params: any, input: any) => unknown[] } = {}) {
	const manifest = existsSync('atlas-extension.json') ? JSON.parse(readFileSync('atlas-extension.json', 'utf8')) : { id: 'x', fields: [{ name: 'cpus' }] };
	const own: string[] = (manifest.fields ?? []).map(({ name }: { name: string }) => `${manifest.id}.${name}`);
	const assets = new Map<string, { id: string; name: string; state: string; category: string; data: Record<string, any> }>();
	const byExternal = new Map<string, string>();
	const relations = new Map<string, { source: string; target: string; type: string; key: string; properties: any }>();
	const groups = new Map<string, any>();
	const collections = new Map<string, Map<string, any>>();
	const observations: any[] = [];
	const log: string[] = [];
	/** names Atlas refuses, and names that match several assets */
	const refuse = new Set<string>();
	const ambiguous = new Set<string>();
	const deleted = new Set<string>();
	const jobs: { action: string; params: any; input: any }[] = [];

	const relationKey = (op: any) => `${op.source}|${op.type}|${op.key ?? ''}`;
	const api = {
		get: async (path: string) => ({
			data: [...(options.identifiers ?? ['serial_number', 'mac_address', 'system_uuid']), ...(options.switched?.includes(path.split('/')[1]!) ? own : [])].map((name) => ({ name }))
		}),
		packageData: async (_pkg: string, { ids }: { ids?: string[] } = {}) => ({
			assets: [...assets.values()].filter(({ id }) => ids?.includes(id)), relations: [], groups: [], categories: {},
			switched_on: (options.switched ?? []).map((id) => ({ id, name: id, path: [id], names: [id] }))
		}),
		agents: {
			run: async (action: string, params: any, input: any) => {
				jobs.push({ action, params, input });
				return { job: { id: 'job' }, results: options.agent?.(action, params, input) ?? [] };
			}
		},
		assets: {
			reconcile: async (items: any[]) => {
				if (items.some((item) => refuse.has(item.create_name)))
					throw new AtlasApiError(422, 'invalid_asset_data', 'The item was refused');
				return {
					change_id: 'c',
					items: items.map((item) => {
						observations.push(item);
						for (const field of manifest.fields ?? []) {
							const value = item.data?.[`${manifest.id}.${field.name}`];
							if (value != null && Array.isArray(value) !== (field.type === 'tags'))
								throw new AtlasApiError(422, 'invalid_asset_data', `${field.name}: must be a ${field.type === 'tags' ? 'list' : 'string'}`);
						}
						if (ambiguous.has(item.create_name)) return { status: 'ambiguous' };
						if (deleted.has(item.create_name)) return { status: 'deleted', asset_id: 'gone' };
						const known = byExternal.get(item.external_id);
						const id = known ?? createHash('md5').update(item.external_id).digest('hex').slice(0, 8);
						const asset = assets.get(id) ?? { id, name: item.create_name, state: 'ACTIVE', category: item.category, data: {} };
						if (item.state) asset.state = item.state;
						Object.assign(asset.data, item.identifiers, item.data);
						assets.set(id, asset);
						byExternal.set(item.external_id, id);
						return { status: known ? 'unchanged' : 'created', asset_id: id, name: asset.name };
					})
				};
			}
		},
		changes: async ({ ops }: { ops: any[] }) => {
			for (const op of ops) {
				if (op.op === 'relation.put') {
					// Atlas allows one host per asset
					if (op.type === 'hosted_on' && [...relations.values()].some((other) => other.source === op.source && other.type === op.type && other.key !== op.key))
						throw new AtlasApiError(409, 'relation_limit', 'An asset can have at most 1 "Hosted on" relation');
					relations.set(relationKey(op), op);
				}
				else if (op.op === 'relation.delete') relations.delete(relationKey(op));
				else if (op.op === 'group.put') {
					for (const { key } of op.members)
						if (!relations.has(relationKey({ ...op, key }))) throw new Error(`group member ${key} is missing`);
					groups.set(`${op.source}|${op.type}|${op.label}`, op);
				}
			}
			return { change_id: 'c', refs: {}, revisions: {} };
		},
		records: (name: string) => {
			const rows = collections.get(name) ?? new Map();
			collections.set(name, rows);
			return {
				list: async ({ key, where = {}, limit = 50, cursor }: any = {}) => {
					const all = [...rows.values()].filter((row) => (!key || row.key === key) &&
						Object.entries(where).every(([key, value]) => row.data[key] === value)
					);
					const start = Number(cursor ?? 0);
					return {
						data: all.slice(start, start + limit),
						next_cursor: all.length > start + limit ? String(start + limit) : null
					};
				},
				put: async (key: string, data: any) => void rows.set(key, { id: key, key, data }),
				putMany: async (records: { key: string; data: any }[]) => {
					for (const { key, data } of records) rows.set(key, { id: key, key, data: structuredClone(data) });
					return { created: records.length, updated: 0 };
				},
				delete: async (id: string) => void rows.delete(id)
			};
		}
	} as unknown as AtlasClient;

	const nameOf = (id: string) => assets.get(id)?.name ?? id;
	return {
		api, assets, relations, groups, collections, observations, log, refuse, ambiguous, deleted, jobs,
		ctx: (settings: Record<string, unknown> = {}) => ({
			api, settings, organization: { id: 'org' }, log: (line: string) => void log.push(line)
		}) as any,
		asset: (name: string) => [...assets.values()].find((asset) => asset.name === name),
		/** relations as `a -type-> b`, sorted */
		drawn: () => [...relations.values()].map((r) => `${nameOf(r.source)} -${r.type}-> ${nameOf(r.target)}`).sort()
	};
}
