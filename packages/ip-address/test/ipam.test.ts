import { describe, expect, it } from 'vitest';
import { AtlasApiError } from '@atlas-cmdb/extension-sdk/server';
import { listSubnets, subnetCategory, summary } from '../server/ipam.js';
import { previewFields } from '../ui/types.js';

const categories = [
	{ id: 'c1', name: 'Subnets', path: ['Network', 'Subnets'] },
	{ id: 'c2', name: 'Old', path: ['Old'], state: 'deleted' }
];

function fakeApi(assets: { id: string; name: string; data?: Record<string, unknown> }[] = []) {
	const calls: string[] = [];
	return {
		calls,
		async get<T>(path: string, query: Record<string, unknown> = {}): Promise<T> {
			calls.push(`${path}?${new URLSearchParams(query as Record<string, string>)}`);
			if (path.startsWith('categories/')) {
				const found = categories.find((c) => c.id === decodeURIComponent(path.slice(11)));
				if (!found) throw new AtlasApiError(404, 'category_not_found', 'Category not found');
				return found as T;
			}
			if (path === 'categories') {
				// two pages, to exercise the cursor
				return (query.cursor
					? { data: categories.slice(1), next_cursor: null }
					: { data: categories.slice(0, 1), next_cursor: 'p2' }) as T;
			}
			if (path === 'assets') {
				expect(query.category).toBe('c1');
				const start = query.cursor ? Number(query.cursor) : 0;
				const slice = assets.slice(start, start + 100);
				return {
					data: slice.map((a) => ({ description: null, updated_at: '2026-01-01T00:00:00.000Z', ...a })),
					next_cursor: start + 100 < assets.length ? String(start + 100) : null
				} as T;
			}
			throw new Error(`unexpected ${path}`);
		}
	};
}

describe('ip-address', () => {
	it('resolves the category by id, by name, and ignores deleted ones', async () => {
		expect(await subnetCategory(fakeApi(), 'c1')).toEqual(categories[0]);
		expect(await subnetCategory(fakeApi(), ' Subnets ')).toEqual(categories[0]);
		expect(await subnetCategory(fakeApi(), '')).toBeNull();
		expect(await subnetCategory(fakeApi(), null)).toBeNull();
		expect(await subnetCategory(fakeApi(), 'missing')).toBeNull();
	});

	it('lists every subnet across pages, sorted naturally', async () => {
		const assets = Array.from({ length: 150 }, (_, i) => ({ id: `a${i}`, name: `net-${150 - i}`, data: { cidr: `10.0.${i}.0/24` } }));
		const api = fakeApi(assets);
		const result = await listSubnets(api, { 'subnet-category': 'c1' });
		expect(result.subnets).toHaveLength(150);
		expect(result.subnets[0]!.name).toBe('net-1');
		expect(result.subnets[1]!.name).toBe('net-2');
		expect(api.calls.filter((call) => call.startsWith('assets'))).toHaveLength(2);
		expect(await summary(fakeApi(assets), { 'subnet-category': 'c1' })).toMatchObject({ count: 150 });
	});

	it('returns no subnets without a category', async () => {
		expect(await listSubnets(fakeApi(), {})).toEqual({ category: null, subnets: [] });
	});

	it('propagates API failures other than not found', async () => {
		const api = {
			get: async () => {
				throw new AtlasApiError(403, 'insufficient_scope', 'Missing scope');
			}
		};
		await expect(subnetCategory(api, 'c1')).rejects.toMatchObject({ status: 403 });
	});

	it('picks the most common plain data fields as columns', () => {
		expect(
			previewFields([
				{ id: '1', name: 'a', description: null, updated_at: '', data: { cidr: 'x', vlan: 1, meta: {} } },
				{ id: '2', name: 'b', description: null, updated_at: '', data: { cidr: 'y' } }
			])
		).toEqual(['cidr', 'vlan']);
	});
});
