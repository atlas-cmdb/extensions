import { TooLarge, type JsonRequest } from '@atlas-cmdb/discovery';

export type Json = <T>(url: string, request?: JsonRequest) => Promise<T>;
type Owner = { kind: string; name: string; controller?: boolean };
type Meta = { name: string; namespace?: string; labels?: Record<string, string>; ownerReferences?: Owner[] };
type Page = { metadata?: { continue?: string } };
type Table = Page & {
	kind?: string;
	columnDefinitions: { name: string }[];
	rows: { cells: unknown[]; object: { metadata: Meta } }[];
};
type NodeList = Page & {
	items: {
		metadata: Meta;
		status?: {
			addresses?: { type: string; address: string }[];
			conditions?: { type: string; status: string }[];
			nodeInfo?: { kubeletVersion?: string; osImage?: string; systemUUID?: string };
		};
	}[];
};

export type Workload = { kind: string; namespace: string; name: string; images?: string; nodes: string[] };
export type Cluster = {
	nodes: { name: string; ready: boolean; version?: string; os?: string; address?: string; uuid?: string }[];
	namespaces: string[];
	workloads: Workload[];
};

/** Reads every page of a list; a page an agent can't relay is asked for again in smaller parts. */
async function pages<T extends Page>(json: Json, url: string, size: number, headers?: Record<string, string>) {
	const found: T[] = [];
	let next: string | undefined;
	do {
		const query = new URLSearchParams({ limit: String(size), ...(next ? { continue: next } : {}) });
		try {
			const page = await json<T>(`${url}?${query}`, { headers });
			found.push(page);
			next = page.metadata?.continue || undefined;
		} catch (error) {
			if (!(error instanceof TooLarge) || size <= 1) throw error;
			size = Math.max(1, Math.floor(size / 4));
			if (!found.length) next = undefined;
		}
	} while (next || !found.length);
	return found;
}

/** Lists as `kubectl get` shows them: metadata and a few columns instead of whole objects. */
async function rows(json: Json, url: string, column: string) {
	const tables = await pages<Table>(json, url, 100, {
		accept: 'application/json;as=Table;v=v1;g=meta.k8s.io'
	});
	return tables.flatMap(({ kind, columnDefinitions, rows }) => {
		if (kind !== 'Table') throw new Error(`${url} did not answer with a table`);
		const at = columnDefinitions.findIndex(({ name }) => name === column);
		return (rows ?? []).map(({ cells, object }) => ({
			meta: object.metadata,
			cell: at < 0 ? undefined : String(cells[at] ?? '')
		}));
	});
}

const KINDS = [
	['Deployment', 'apis/apps/v1/deployments'],
	['StatefulSet', 'apis/apps/v1/statefulsets'],
	['DaemonSet', 'apis/apps/v1/daemonsets'],
	['CronJob', 'apis/batch/v1/cronjobs']
] as const;

export async function read(address: string, json: Json, skip: (namespace: string) => boolean): Promise<Cluster> {
	const nodePages = await pages<NodeList>(json, `${address}/api/v1/nodes`, 20);
	const namespaces = (await rows(json, `${address}/api/v1/namespaces`, 'Status'))
		.map(({ meta }) => meta.name)
		.filter((name) => !skip(name));

	const workloads = new Map<string, Workload>();
	for (const [kind, path] of KINDS)
		for (const { meta, cell } of await rows(json, `${address}/${path}`, 'Images'))
			if (!skip(meta.namespace!))
				workloads.set(`${kind}/${meta.namespace}/${meta.name}`, {
					kind,
					namespace: meta.namespace!,
					name: meta.name,
					images: cell || undefined,
					nodes: []
				});
	for (const { meta, cell: node } of await rows(json, `${address}/api/v1/pods`, 'Node')) {
		const owner = meta.ownerReferences?.find(({ controller }) => controller);
		if (!owner || !node || node === '<none>') continue;
		// the pods of a deployment belong to a replica set named after it and the hash of its template
		const hash = meta.labels?.['pod-template-hash'];
		const [kind, name] =
			owner.kind === 'ReplicaSet' && hash && owner.name.endsWith(`-${hash}`)
				? ['Deployment', owner.name.slice(0, -hash.length - 1)]
				: [owner.kind, owner.name];
		const workload = workloads.get(`${kind}/${meta.namespace}/${name}`);
		if (workload && !workload.nodes.includes(node)) workload.nodes.push(node);
	}
	return {
		nodes: nodePages.flatMap(({ items }) =>
			items.map(({ metadata, status }) => ({
				name: metadata.name,
				ready: status?.conditions?.some(({ type, status }) => type === 'Ready' && status === 'True') ?? false,
				version: status?.nodeInfo?.kubeletVersion,
				os: status?.nodeInfo?.osImage,
				address: status?.addresses?.find(({ type }) => type === 'InternalIP')?.address,
				uuid: status?.nodeInfo?.systemUUID?.toLowerCase()
			}))
		),
		namespaces,
		workloads: [...workloads.values()]
	};
}
