import { each, mac } from '@atlas-cmdb/discovery';
import type { Machine, Power, Reader } from './types.js';

type Cluster = { cluster: string; name: string };
type Host = { host: string; name: string; connection_state?: string; power_state?: string };
type Vm = { vm: string; name: string; power_state?: string; cpu_count?: number; memory_size_MiB?: number; memory_size_mib?: number };
type Details = {
	identity?: { bios_uuid?: string };
	nics?: Record<string, { mac_address?: string }>;
};
const POWER: Record<string, Power> = { POWERED_ON: 'on', POWERED_OFF: 'off', SUSPENDED: 'suspended' };

export const vsphere: Reader = async (address, json, isNew) => {
	const session = await json<string>(`${address}/api/session`, { method: 'POST' });
	const as = { login: false, headers: { 'vmware-api-session-id': session } };
	const get = <T>(path: string) => json<T>(`${address}/api/${path}`, as);
	try {
		const clusters = await get<Cluster[]>('vcenter/cluster');
		const clusterOf = new Map<string, string>();
		await each(clusters, 4, async ({ cluster }) => {
			for (const { host } of await get<Host[]>(`vcenter/host?clusters=${encodeURIComponent(cluster)}`))
				clusterOf.set(host, cluster);
		});
		const hosts = await get<Host[]>('vcenter/host');
		if (!hosts.length) throw new Error('No hosts are visible; give the user the Read-only role on the vCenter');
		const machines = (
			await each(hosts, 4, async ({ host }) => {
				const list = await get<Vm[]>(`vcenter/vm?hosts=${encodeURIComponent(host)}`);
				return each(list, 2, async (vm): Promise<Machine> => {
					const ref = `vm/${vm.vm}`;
					// spelled differently in the documentation of version 9
					const memory = vm.memory_size_MiB ?? vm.memory_size_mib;
					const machine: Machine = {
						ref,
						name: vm.name,
						host: `host/${host}`,
						power: POWER[vm.power_state ?? ''],
						cpus: vm.cpu_count,
						memoryBytes: memory && memory * 2 ** 20
					};
					if (!isNew(ref)) return machine;
					const details = await get<Details>(`vcenter/vm/${encodeURIComponent(vm.vm)}`).catch(
						(): Details => ({})
					);
					return {
						...machine,
						mac: mac(Object.values(details.nics ?? {})[0]?.mac_address),
						uuid: details.identity?.bios_uuid?.toLowerCase()
					};
				});
			})
		).flat();
		return {
			platform: 'VMware vSphere',
			clusters: clusters.map(({ cluster, name }) => ({ ref: `cluster/${cluster}`, name })),
			hosts: hosts.map(({ host, name, connection_state, power_state }) => ({
				ref: `host/${host}`,
				name,
				cluster: clusterOf.has(host) ? `cluster/${clusterOf.get(host)}` : undefined,
				// a host vCenter lost contact with may well be running
				online:
					power_state === 'POWERED_OFF'
						? false
						: connection_state === 'CONNECTED' && power_state === 'POWERED_ON'
							? true
							: undefined
			})),
			machines
		};
	} finally {
		await json(`${address}/api/session`, { ...as, method: 'DELETE' }).catch(() => undefined);
	}
};
