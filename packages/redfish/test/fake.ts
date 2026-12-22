import { vi } from 'vitest';
import { AtlasApiError, type AgentJob, type ExtensionRecord } from '@atlas-cmdb/extension-sdk/server';
import type { Ctx } from '../server/functions.js';

/** A fake call context: an in-memory record store, fake agent jobs and a few assets. */

export const systems = [
	{
		path: '/redfish/v1/Systems',
		status: 200,
		body: { Members: [{ '@odata.id': '/redfish/v1/Systems/1' }] }
	},
	{
		path: '/redfish/v1/Systems/1',
		status: 200,
		body: {
			Name: 'web-1',
			Model: 'R650',
			SerialNumber: 'S1',
			PowerState: 'On',
			Status: { Health: 'OK' },
			Links: { Chassis: [{ '@odata.id': '/redfish/v1/Chassis/1' }] }
		}
	}
];

export const job = (id: string, status: AgentJob['status'], error: string | null = null): AgentJob => ({
	id,
	action: 'redfish.get',
	status,
	tags: [],
	agent: null,
	summary: null,
	error,
	result_count: 0,
	created_at: '2026-11-28T00:00:00.000Z',
	claimed_at: null,
	finished_at: null
});

export function fakeStore() {
	const collections = new Map<string, ExtensionRecord[]>();
	let next = 0;
	const rows = (name: string) => {
		if (!collections.has(name)) collections.set(name, []);
		return collections.get(name)!;
	};
	const notFound = () => new AtlasApiError(404, 'not_found', 'Record not found');
	const now = () => new Date().toISOString();
	const records = (name: string) => ({
		list: async (query: { key?: string; where?: Record<string, string>; limit?: number; cursor?: string } = {}) => {
			const matching = rows(name).filter(
				(record) =>
					(!query.key || record.key === query.key) &&
					Object.entries(query.where ?? {}).every(([field, value]) => record.data[field] === value)
			);
			const start = query.cursor ? Number(query.cursor) : 0;
			const limit = query.limit ?? 50;
			return {
				data: matching.slice(start, start + limit),
				next_cursor: start + limit < matching.length ? String(start + limit) : null
			};
		},
		get: async (id: string) => rows(name).find((record) => record.id === id) ?? Promise.reject(notFound()),
		create: async (data: Record<string, unknown>, key?: string) => {
			const record = { id: `r${++next}`, key: key ?? null, data, created_at: now(), updated_at: now() };
			rows(name).push(record);
			return record;
		},
		replace: async (id: string, data: Record<string, unknown>) => {
			const record = rows(name).find((row) => row.id === id);
			if (!record) throw notFound();
			record.data = data;
			return record;
		},
		put: async (key: string, data: Record<string, unknown>) => {
			const existing = rows(name).find((record) => record.key === key);
			if (existing) {
				existing.data = data;
				return existing;
			}
			return records(name).create(data, key);
		},
		delete: async (id: string) => {
			collections.set(
				name,
				rows(name).filter((record) => record.id !== id)
			);
		}
	});
	return { records, rows };
}

export function fakeCtx(
	settings: Record<string, any> = { credential: 'bmc' },
	options: { organization?: string; permissions?: string[] | null } = {}
) {
	const store = fakeStore();
	const agents = {
		create: vi.fn(),
		job: vi.fn(),
		results: vi.fn(),
		cancel: vi.fn(async (id: string) => job(id, 'cancelled')),
		run: vi.fn()
	};
	const assets = [
		{ id: 'asset-1', name: 'Web server 1', description: null },
		{ id: 'asset-2', name: 'Database', description: 'primary' }
	];
	const get = vi.fn(async (path: string, query: Record<string, unknown> = {}) => {
		if (path === 'assets')
			return { data: assets.filter((asset) => asset.name.toLowerCase().includes(String(query.q).toLowerCase())) };
		const asset = assets.find((entry) => path === `assets/${entry.id}`);
		if (asset) return asset;
		throw new AtlasApiError(404, 'asset_not_found', 'Asset not found');
	});
	const log: string[] = [];
	const post = vi.fn();
	const ctx = {
		organization: { id: options.organization ?? 'org-1' },
		user: options.permissions === null ? undefined : { id: 'user-1', permissions: options.permissions ?? ['organization:view', 'content:edit', 'organization:manage'] },
		settings,
		api: { agents, records: store.records, get, post },
		log: (line: string) => void log.push(line)
	};
	return { ctx: ctx as unknown as Ctx & { log: (line: string) => void }, agents, store, get, post, log };
}
