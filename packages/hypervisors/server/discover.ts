import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import {
	agentJson,
	defined,
	eachSource,
	registered,
	list,
	sync,
	targets,
	text,
	type Item,
	type Link,
	type SyncResult
} from '@atlas-cmdb/discovery';
import { proxmox } from './proxmox.js';
import type { Inventory, Power, Reader } from './types.js';
import { vsphere } from './vsphere.js';

const POWER_LABELS: Record<NonNullable<Power>, string> = { on: 'On', off: 'Off', suspended: 'Suspended' };
const stateOf = (on: boolean | undefined) => (on === undefined ? undefined : on ? 'ACTIVE' : 'INACTIVE');

export type Categories = { machines?: string; hosts?: string; clusters?: string };

export function describe(found: Inventory, categories: Categories): { items: Item[]; links: Link[] } {
	const items: Item[] = [
		...found.clusters.map(({ ref, name }) => ({ ref, name, category: categories.clusters })),
		...found.hosts.map(
			({ ref, name, online }): Item => ({ ref, name, category: categories.hosts, state: stateOf(online) })
		),
		...found.machines.map(
			(machine): Item => ({
				ref: machine.ref,
				name: machine.name,
				category: categories.machines,
				state: stateOf(machine.power && machine.power === 'on'),
				identifiers: defined({ mac_address: machine.mac, system_uuid: machine.uuid }),
				fields: machine.partial
					? undefined
					: {
							platform: found.platform,
							cpus: machine.cpus ?? null,
							memory: machine.memoryBytes ? Math.round((machine.memoryBytes / 2 ** 30) * 100) / 100 : null,
							power: machine.power ? POWER_LABELS[machine.power] : null
						}
			})
		)
	];
	const links: Link[] = [
		...found.hosts.flatMap(({ ref, cluster }) =>
			cluster ? [{ from: ref, to: cluster, type: 'part_of', key: 'cluster' }] : []
		),
		...found.machines.flatMap(({ ref, host }) =>
			host ? [{ from: ref, to: host, type: 'hosted_on', key: 'hypervisor' }] : []
		)
	];
	return { items, links };
}

export async function discover(ctx: JobContext) {
	const { settings, api, log } = ctx;
	const tags = list(settings, 'agent-tags');
	const categories: Categories = {
		machines: text(settings, 'vm-category'),
		hosts: text(settings, 'host-category'),
		clusters: text(settings, 'cluster-category')
	};
	const sources = (
		[
			['proxmox', proxmox],
			['vsphere', vsphere]
		] as [string, Reader][]
	).flatMap(([kind, reader]) =>
		targets(settings, kind, `${kind}-credential`).map((target) => ({ ...target, kind, reader }))
	);
	if (!sources.length) return void log('Enter an address of Proxmox or vCenter in the settings');
	const total = { machines: 0, created: 0, updated: 0 };
	await eachSource(
		sources,
		({ address }) => address,
		log,
		async ({ kind, reader, address, credential }) => {
			const source = `${kind}:${address}`;
			const before = await registered(api, source);
			const found = await reader(address, agentJson(api, { credential, tags }), (ref) => !before.has(ref));
			const { items, links } = describe(found, categories);
			const result: SyncResult = await sync(ctx, 'hypervisors', source, { items, links });
			total.machines += found.machines.length;
			total.created += result.created;
			total.updated += result.updated;
		}
	);
	return total;
}
