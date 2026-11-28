import { AtlasApiError, type AtlasClient } from '@atlas-cmdb/extension-sdk/server';
import type { IpamSubnet, IpamSubnets, IpamSummary, SubnetCategory } from '../ui/types.js';

/** At most this many subnets are listed (pages of 100 from the Atlas API). */
export const MAX_SUBNETS = 2000;

type Category = SubnetCategory & { state?: string };
type Page<T> = { data: T[]; next_cursor: string | null };
type Asset = {
	id: string;
	name: string;
	description: string | null;
	data: Record<string, unknown> | null;
	updated_at: string;
};

type Api = Pick<AtlasClient, 'get'>;

const brief = (category: Category): SubnetCategory => ({
	id: category.id,
	name: category.name,
	path: category.path ?? []
});

/**
 * The configured subnet category: the setting holds the category id (set through the
 * settings form) or, from the former built-in integration, its name.
 */
export async function subnetCategory(api: Api, setting: unknown): Promise<SubnetCategory | null> {
	const value = typeof setting === 'string' ? setting.trim() : '';
	if (!value) return null;
	try {
		const category = await api.get<Category>(`categories/${encodeURIComponent(value)}`);
		if (category.state !== 'deleted') return brief(category);
	} catch (error) {
		if (!(error instanceof AtlasApiError) || (error.status !== 404 && error.status !== 400)) throw error;
	}
	let cursor: string | null = null;
	do {
		const page: Page<Category> = await api.get<Page<Category>>('categories', { limit: 100, cursor });
		const match = page.data.find((category) => category.name === value);
		if (match) return brief(match);
		cursor = page.next_cursor;
	} while (cursor);
	return null;
}

export async function listSubnets(api: Api, settings: Record<string, unknown>): Promise<IpamSubnets> {
	const category = await subnetCategory(api, settings['subnet-category']);
	if (!category) return { category: null, subnets: [] };
	const subnets: IpamSubnet[] = [];
	let cursor: string | null = null;
	do {
		const page: Page<Asset> = await api.get<Page<Asset>>('assets', {
			category: category.id,
			limit: 100,
			cursor
		});
		for (const asset of page.data)
			subnets.push({
				id: asset.id,
				name: asset.name,
				description: asset.description,
				data: asset.data ?? {},
				updated_at: asset.updated_at
			});
		cursor = subnets.length < MAX_SUBNETS ? page.next_cursor : null;
	} while (cursor);
	subnets.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
	return { category, subnets: subnets.slice(0, MAX_SUBNETS) };
}

export async function summary(api: Api, settings: Record<string, unknown>): Promise<IpamSummary> {
	const { category, subnets } = await listSubnets(api, settings);
	return { category, count: subnets.length };
}
