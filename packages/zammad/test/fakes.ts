import { AtlasApiError } from '@atlas-cmdb/extension-sdk/server';
import type { Ctx } from '../server/tickets.js';

export const ORG = 'org-1';
export const ZAMMAD = 'https://support.example.test';
export const ASSET_A = '6f1c2d3e-4a5b-4c6d-8e7f-901234567890';
export const ASSET_B = '7a2b3c4d-5e6f-4a7b-8c9d-0e1f23456789';
export const CATEGORY = '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7081';

export const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
	new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers }
	});

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;

const PARENT = '3a1c2d3e-4a5b-4c6d-8e7f-901234567890';

export const categories = [
	{ id: PARENT, name: 'Office', path: [PARENT] },
	{
		id: CATEGORY,
		name: 'Printers',
		path: [PARENT, CATEGORY],
		fields: [
			{ name: 'ip', label: 'IP address', type: 'text' },
			{ name: 'secret', label: 'Admin password', type: 'password' },
			{ name: 'ports', label: 'Ports', type: 'number' },
			{ name: 'notes', label: 'Notes', type: 'text' },
			{ name: 'meta', label: 'Meta', type: 'json' }
		]
	}
];

export const assets: Record<string, Record<string, unknown>> = {
	[ASSET_A]: {
		id: ASSET_A,
		name: 'Printer 1',
		state: 'ACTIVE',
		category_id: CATEGORY,
		data: { ip: '10.0.0.5', secret: 'hunter2', ports: 2, notes: '  ', meta: { a: 1 } }
	},
	[ASSET_B]: { id: ASSET_B, name: 'Printer 2', state: 'DELETED', category_id: CATEGORY, data: {} }
};

export type Fake = Ctx & {
	calls: { zammad: { url: URL; init: RequestInit }[]; api: string[] };
	records: Map<string, { id: string; key: string; data: Record<string, unknown> }>;
};

/** A function context: Zammad answers through `zammad`, the Atlas API from the fixtures above. */
export function fakeCtx(zammad: Route, settings: Ctx['settings'] = {}): Fake {
	const calls: Fake['calls'] = { zammad: [], api: [] };
	const records: Fake['records'] = new Map();
	let nextId = 1;
	const api = {
		async get<T>(path: string, query: Record<string, unknown> = {}): Promise<T> {
			calls.api.push(`GET ${path}?${new URLSearchParams(
				Object.entries(query).filter(([, v]) => v !== undefined && v !== null) as [string, string][]
			)}`);
			if (path === 'categories') return { data: categories, next_cursor: null } as T;
			if (path.startsWith('assets/')) {
				const asset = assets[decodeURIComponent(path.slice(7))];
				if (!asset) throw new AtlasApiError(404, 'asset_not_found', 'Asset not found');
				return asset as T;
			}
			if (path === 'assets')
				return {
					data: Object.values(assets).filter((asset) =>
						String(asset.name).toLowerCase().includes(String(query.q ?? '').toLowerCase())
					),
					next_cursor: null
				} as T;
			throw new Error(`unexpected ${path}`);
		},
		async request<T>(method: string, path: string): Promise<T> {
			calls.api.push(`${method} ${path}`);
			if (path === `../${ORG}`) return { id: ORG, name: 'Datalab' } as T;
			throw new Error(`unexpected ${path}`);
		},
		async members() {
			return [
				{ id: 'u1', given_name: 'Ada', family_name: 'Lovelace', email: 'ada@example.test', picture: null, role: 'MEMBER' },
				{ id: 'u2', given_name: 'Alan', family_name: 'Turing', email: 'alan@example.test', picture: null, role: 'ADMIN' }
			];
		},
		records(collection: string) {
			const all = () => [...records.values()].filter((record) => record.id.startsWith(`${collection}/`));
			return {
				async list(query: { key?: string } = {}) {
					return { data: all().filter((record) => !query.key || record.key === query.key), next_cursor: null };
				},
				async put(key: string, data: Record<string, unknown>) {
					const existing = all().find((record) => record.key === key);
					const record = { id: existing?.id ?? `${collection}/${nextId++}`, key, data };
					records.set(record.id, record);
					return record;
				},
				async delete(id: string) {
					records.delete(id);
				}
			};
		},
		agents: {
			async run() {
				throw new Error('no agents in this test');
			}
		}
	};
	const fetch = async (url: string, init: RequestInit = {}) => {
		const parsed = new URL(url);
		calls.zammad.push({ url: parsed, init });
		return zammad(parsed, init);
	};
	return {
		organization: { id: ORG },
		settings: { url: ZAMMAD, token: 'top-secret', ...settings },
		api: api as unknown as Ctx['api'],
		fetch,
		atlasUrl: 'https://atlas.example.test',
		file: (file) => ({ ...file }) as ReturnType<Ctx['file']>,
		calls,
		records
	};
}

export const ticket = (id: number, extra: Record<string, unknown> = {}) => ({
	id,
	number: String(10000 + id),
	title: `Ticket ${id}`,
	state: 'open',
	priority: '2 normal',
	owner: 'agent-1',
	created_at: '2026-11-10T10:00:00Z',
	updated_at: '2026-11-11T10:00:00Z',
	...extra
});
