/** Shared by the server part and the UI elements. */
export type SubnetCategory = { id: string; name: string; path: string[] };

export type IpamSubnet = {
	id: string;
	name: string;
	description: string | null;
	data: Record<string, unknown>;
	updated_at: string;
};

export type IpamSubnets = { category: SubnetCategory | null; subnets: IpamSubnet[] };

export type IpamSummary = { category: SubnetCategory | null; count: number };

/** Up to `max` data keys that hold plain values in most subnets: the table's extra columns. */
export function previewFields(subnets: IpamSubnet[], max = 4): string[] {
	const counts = new Map<string, number>();
	for (const subnet of subnets)
		for (const [key, value] of Object.entries(subnet.data ?? {}))
			if (value !== null && value !== '' && typeof value !== 'object')
				counts.set(key, (counts.get(key) ?? 0) + 1);
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, max)
		.map(([key]) => key);
}

export const failureMessage = (reason: unknown, fallback: string) =>
	reason instanceof Error ? reason.message : fallback;
