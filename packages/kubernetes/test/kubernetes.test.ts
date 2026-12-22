import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { discover, matcher } from '../server/discover.js';

type Entry = { meta: any; cell?: string };
const deployment = (name: string, namespace = 'shop'): Entry => ({ meta: { name, namespace }, cell: 'nginx:1,sidecar:2' });
const pod = (node: string, owner: any, labels = {}, namespace = 'shop'): Entry => ({
	meta: { name: 'p', namespace, labels, ownerReferences: [{ controller: true, ...owner }] }, cell: node
});
const node = (name: string, ready = 'True') => ({
	metadata: { name },
	status: {
		addresses: [{ type: 'Hostname', address: name }, { type: 'InternalIP', address: '10.1.0.1' }],
		conditions: [{ type: 'Ready', status: ready }],
		nodeInfo: { kubeletVersion: 'v1.31.0', osImage: 'Talos', systemUUID: 'ABC' }
	}
});
/** An API server that pages, answers tables when asked to, and may be too large for an agent. */
function server(largest = 1000) {
	const lists: Record<string, any[]> = {
		'/api/v1/nodes': [node('n1'), node('n2', 'False')],
		'/api/v1/namespaces': [{ meta: { name: 'shop' } }, { meta: { name: 'kube-system' } }],
		'/apis/apps/v1/deployments': [deployment('web'), deployment('api'), deployment('dns', 'kube-system')],
		'/apis/apps/v1/statefulsets': [{ meta: { name: 'db', namespace: 'shop' }, cell: 'postgres:16' }],
		'/apis/apps/v1/daemonsets': [],
		'/apis/batch/v1/cronjobs': [{ meta: { name: 'nightly', namespace: 'shop' } }],
		'/api/v1/pods': [
			pod('n1', { kind: 'ReplicaSet', name: 'web-abc12' }, { 'pod-template-hash': 'abc12' }),
			pod('n2', { kind: 'ReplicaSet', name: 'web-abc12' }, { 'pod-template-hash': 'abc12' }),
			pod('n2', { kind: 'StatefulSet', name: 'db' }),
			pod('<none>', { kind: 'StatefulSet', name: 'db' }),
			pod('n1', { kind: 'Job', name: 'nightly-1' })
		]
	};
	const agent = (_action: string, { url, headers }: any, { credential }: any) => {
		const { pathname, searchParams } = new URL(url);
		const list = lists[pathname];
		if (!list) return [{ status: 403, body: '{}' }];
		if (credential !== 'token') return [{ status: 401, body: '{}' }];
		const limit = Number(searchParams.get('limit'));
		if (limit > largest) return [{ status: 200, body: '{', truncated: true }];
		const start = Number(searchParams.get('continue') ?? 0);
		const part = list.slice(start, start + limit);
		const metadata = start + limit < list.length ? { continue: String(start + limit) } : {};
		const body = headers.accept.includes('as=Table')
			? {
					kind: 'Table', metadata, columnDefinitions: [{ name: 'Name' }, { name: pathname.endsWith('pods') ? 'Node' : 'Images' }],
					rows: part.map(({ meta, cell }) => ({ cells: [meta.name, cell], object: { metadata: meta } }))
				}
			: { metadata, items: part };
		return [{ status: 200, body: JSON.stringify(body) }];
	};
	return { agent, lists };
}
const settings = {
	clusters: ['https://k8s.example:6443'], credential: 'token', 'skip-namespaces': ['kube-*'],
	'workload-category': 'w', 'node-category': 'n', 'namespace-category': 'ns', 'cluster-category': 'c'
};
const drawn = [
	'api -part_of-> shop', 'db -kubernetes.runs_on-> n2', 'db -part_of-> shop', 'n1 -part_of-> k8s.example',
	'n2 -part_of-> k8s.example', 'nightly -part_of-> shop', 'shop -part_of-> k8s.example',
	'web -kubernetes.runs_on-> n1', 'web -kubernetes.runs_on-> n2', 'web -part_of-> shop'
];

describe('Kubernetes', () => {
	it.each([1000, 1])('registers the cluster, also when an agent relays little (%i)', async (largest) => {
		const { agent, lists } = server(largest);
		const atlas = fakeAtlas({ agent, switched: ['w'] });
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toEqual(drawn);
		expect([...atlas.groups.values()].map(({ label, members }) => [label, members.length])).toEqual([['Nodes', 2]]);
		expect(atlas.asset('web')!.data).toMatchObject({ 'kubernetes.kind': 'Deployment', 'kubernetes.images': 'nginx:1\nsidecar:2' });
		expect(atlas.asset('n2')).toMatchObject({ state: 'DEGRADED', data: { system_uuid: 'abc' } });
		expect(atlas.asset('dns')).toBeUndefined();

		lists['/api/v1/pods'] = lists['/api/v1/pods']!.slice(1);
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toEqual(drawn.filter((line) => line !== 'web -kubernetes.runs_on-> n1'));
	});

	it('changes nothing when part of the cluster may not be read', async () => {
		const { agent, lists } = server();
		const atlas = fakeAtlas({ agent });
		await discover(atlas.ctx(settings));
		delete lists['/api/v1/pods'];
		await expect(discover(atlas.ctx(settings))).rejects.toThrow('No source could be read');
		expect(atlas.drawn()).toEqual(drawn);
		expect(atlas.log.at(-1)).toContain('/api/v1/pods answered 403 (check the credential');
	});

	it('matches namespaces with an asterisk', () => {
		const skip = matcher(['kube-*', 'a.b']);
		expect(['kube-system', 'my-kube-x', 'a.b', 'axb'].map(skip)).toEqual([true, false, true, false]);
		expect(matcher([])('x')).toBe(false);
	});
});
