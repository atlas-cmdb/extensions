import { each, mac, TooLarge } from '@atlas-cmdb/discovery';
import type { Machine, Power, Reader } from './types.js';

type Entry = { type: string; name?: string; online?: number };
type Resource = {
	type?: string;
	vmid: number | string;
	name?: string;
	node?: string;
	status?: string;
	template?: number;
	maxcpu?: number;
	cpus?: number;
	maxmem?: number;
};
type Kind = 'qemu' | 'lxc';

const POWER: Record<string, Power> = { running: 'on', stopped: 'off', paused: 'suspended', suspended: 'suspended' };

export const proxmox: Reader = async (address, json, isNew) => {
	const get = async <T>(path: string) => (await json<{ data: T }>(`${address}/api2/json/${path}`)).data;
	const status = await get<Entry[]>('cluster/status');
	const cluster = status.find(({ type }) => type === 'cluster');
	const nodes = status.filter(({ type, name }) => type === 'node' && name);
	if (!nodes.length) throw new Error('No nodes are visible; check that the token has the role PVEAuditor on /');

	let resources: Resource[];
	try {
		resources = await get<Resource[]>('cluster/resources?type=vm');
	} catch (error) {
		if (!(error instanceof TooLarge)) throw error;
		// more than an agent relays in one answer: per node instead. One that is offline can't
		// list its machines, and leaving them out would take them for removed.
		const offline = nodes.find(({ online }) => online === 0);
		if (offline) throw new Error(`${offline.name} is offline and the cluster is too large to read at once`);
		resources = (
			await each(
				nodes.flatMap(({ name }) => (['qemu', 'lxc'] as Kind[]).map((type) => ({ node: name!, type }))),
				4,
				async ({ node, type }) =>
					(await get<Resource[]>(`nodes/${encodeURIComponent(node)}/${type}`)).map((entry) => ({ ...entry, node, type }))
			)
		).flat();
	}

	const machines = await each(
		resources.filter(
			({ type, template, name, vmid }) =>
				(type === 'qemu' || type === 'lxc') &&
				Number(template) !== 1 &&
				// while its node is offline a machine has only a number, and may be a template: wait
				(name || !isNew(`vm/${vmid}`))
		),
		4,
		async (entry): Promise<Machine> => {
			const ref = `vm/${entry.vmid}`;
			const machine: Machine = {
				ref,
				name: entry.name || `VM ${entry.vmid}`,
				partial: !entry.name,
				host: entry.node && `host/${entry.node}`,
				power: POWER[entry.status ?? ''],
				cpus: entry.maxcpu ?? entry.cpus,
				memoryBytes: entry.maxmem
			};
			if (!isNew(ref) || !entry.node) return machine;
			// identifiers help to recognise an asset; without them the machine is still registered
			const config = await get<Record<string, unknown>>(
				`nodes/${encodeURIComponent(entry.node)}/${entry.type}/${entry.vmid}/config`
			).catch(() => ({}) as Record<string, unknown>);
			const cards = Object.keys(config).filter((key) => /^net\d+$/.test(key)).sort();
			return {
				...machine,
				mac: mac(/([0-9a-f]{2}:){5}[0-9a-f]{2}/i.exec(String(config[cards[0] ?? ''] ?? ''))?.[0]),
				uuid: /uuid=([0-9a-f-]{36})/i.exec(String(config.smbios1 ?? ''))?.[1]?.toLowerCase()
			};
		}
	);
	return {
		platform: 'Proxmox VE',
		clusters: cluster?.name ? [{ ref: 'cluster', name: cluster.name }] : [],
		hosts: nodes.map(({ name, online }) => ({
			ref: `host/${name}`,
			name: name!,
			cluster: cluster?.name ? 'cluster' : undefined,
			online: online === undefined ? undefined : online === 1
		})),
		machines
	};
};
