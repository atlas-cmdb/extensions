import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import { text } from './http.js';
import { sync, type Item, type Link } from './sync.js';

/** What the AWS and Azure extensions have in common. */

export type CloudItem = {
	ref: string;
	what: 'instance' | 'database' | 'balancer' | 'network' | 'account';
	name: string;
	/** the network it is attached to, or for a network its account */
	on?: string;
	running?: boolean;
	kind: string;
	region?: string;
	size?: string;
	address?: string;
	engine?: string;
};

export function cloudInventory(found: CloudItem[], settings: Record<string, unknown>): { items: Item[]; links: Link[] } {
	const refs = new Map(found.map((entry) => [entry.ref, entry]));
	const items = found.map(
		(entry): Item => ({
			ref: entry.ref,
			name: entry.name,
			category: text(settings, `${entry.what}-category`),
			state: entry.running === undefined ? undefined : entry.running ? 'ACTIVE' : 'INACTIVE',
			fields: {
				kind: entry.kind,
				region: entry.region ?? null,
				resource_id: entry.ref,
				size: entry.size ?? null,
				address: entry.address ?? null,
				engine: entry.engine ?? null
			}
		})
	);
	const links = found.flatMap(({ ref, what, on }): Link[] =>
		on && refs.has(on)
			? [
					what === 'network'
						? { from: ref, to: on, type: 'part_of', key: 'account' }
						: // not `part_of`: a stopped machine doesn't degrade its network
							{ from: ref, to: on, type: 'hosted_on', key: 'network' }
				]
			: []
	);
	return { items, links };
}

export async function syncCloud(ctx: JobContext, pkg: string, source: string, found: CloudItem[]) {
	const result = await sync(ctx, pkg, source, cloudInventory(found, ctx.settings));
	return { found: found.length, created: result.created, updated: result.updated };
}
