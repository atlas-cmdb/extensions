import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import { agentJson, defined, eachSource, list, sync, targets, text, type Item, type Link } from '@atlas-cmdb/discovery';
import { read, type Cluster } from './cluster.js';

export type Categories = { workloads?: string; nodes?: string; namespaces?: string; clusters?: string };

export function describe(name: string, found: Cluster, categories: Categories): { items: Item[]; links: Link[] } {
	const items: Item[] = [{ ref: 'cluster', name, category: categories.clusters }];
	const links: Link[] = [];
	for (const node of found.nodes) {
		const ref = `node/${node.name}`;
		items.push({
			ref,
			name: node.name,
			category: categories.nodes,
			state: node.ready ? 'ACTIVE' : 'DEGRADED',
			identifiers: defined({ system_uuid: node.uuid }),
			fields: {
				kind: 'Node',
				version: node.version ?? null,
				operating_system: node.os ?? null,
				address: node.address ?? null
			}
		});
		links.push({ from: ref, to: 'cluster', type: 'part_of', key: 'cluster' });
	}
	for (const namespace of found.namespaces) {
		const ref = `namespace/${namespace}`;
		items.push({ ref, name: namespace, category: categories.namespaces, fields: { kind: 'Namespace' } });
		links.push({ from: ref, to: 'cluster', type: 'part_of', key: 'cluster' });
	}
	for (const workload of found.workloads) {
		const ref = `${workload.kind}/${workload.namespace}/${workload.name}`;
		items.push({
			ref,
			name: workload.name,
			category: categories.workloads,
			fields: {
				kind: workload.kind,
				namespace: workload.namespace,
				images: workload.images?.split(',').join('\n') ?? null
			}
		});
		links.push({ from: ref, to: `namespace/${workload.namespace}`, type: 'part_of', key: 'namespace' });
		for (const node of workload.nodes)
			links.push({ from: ref, to: `node/${node}`, type: 'kubernetes.runs_on', key: node.slice(0, 200), group: 'Nodes' });
	}
	return { items, links };
}

/** `kube-*` and the like. */
export const matcher = (patterns: string[]) => {
	const all = patterns.map(
		(pattern) => new RegExp(`^${pattern.split('*').map((part) => part.replace(/[^\w-]/g, '\\$&')).join('.*')}$`)
	);
	return (name: string) => all.some((pattern) => pattern.test(name));
};

export async function discover(ctx: JobContext) {
	const { settings, api, log } = ctx;
	const tags = list(settings, 'agent-tags');
	const skip = matcher(list(settings, 'skip-namespaces'));
	const categories: Categories = {
		workloads: text(settings, 'workload-category'),
		nodes: text(settings, 'node-category'),
		namespaces: text(settings, 'namespace-category'),
		clusters: text(settings, 'cluster-category')
	};
	const total = { nodes: 0, workloads: 0 };
	await eachSource(
		targets(settings, 'clusters', 'credential'),
		({ address }) => address,
		log,
		async ({ address, credential }) => {
			const found = await read(address, agentJson(api, { credential, tags }), skip);
			await sync(ctx, 'kubernetes', address, describe(new URL(address).hostname, found, categories));
			total.nodes += found.nodes.length;
			total.workloads += found.workloads.length;
		}
	);
	return total;
}
