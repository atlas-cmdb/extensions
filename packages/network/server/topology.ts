import { defined, type Item, type Link } from '@atlas-cmdb/discovery';
import { shortName, type Neighbour, type Reading } from './snmp.js';

export type Categories = { switches?: string; neighbours?: string; ports?: string };

type Device = { ref: string; reading?: Reading; neighbour?: Neighbour };
type Cable = { a: string; aPort: string; b: string; bPort: string };

/** Turns the readings, core first, into devices and the connections between them. */
export function topology(readings: Reading[], categories: Categories): { items: Item[]; links: Link[] } {
	const devices = new Map<string, Device>();
	const byMac = new Map<string, string>();
	const byName = new Map<string, string>();
	const byAddress = new Map<string, string>();
	const learn = (ref: string, about: { mac?: string; name?: string; address?: string }) => {
		if (about.mac && !byMac.has(about.mac)) byMac.set(about.mac, ref);
		if (about.address && !byAddress.has(about.address)) byAddress.set(about.address, ref);
		if (about.name && !byName.has(shortName(about.name))) byName.set(shortName(about.name), ref);
	};
	for (const reading of readings) {
		const ref = `device/${reading.address}`;
		devices.set(ref, { ref, reading });
		learn(ref, { ...reading, address: reading.address.split(':')[0] });
	}

	const cables = new Map<string, Cable>();
	for (const reading of readings) {
		const from = `device/${reading.address}`;
		for (const neighbour of reading.neighbours) {
			let to =
				(neighbour.mac && byMac.get(neighbour.mac)) ??
				(neighbour.address && byAddress.get(neighbour.address)) ??
				(neighbour.name && byName.get(shortName(neighbour.name)));
			if (!to) {
				to = `neighbour/${neighbour.mac ?? (neighbour.name ? shortName(neighbour.name) : neighbour.address)}`;
				devices.set(to, { ref: to, neighbour });
			}
			learn(to, neighbour);
			if (to === from) continue;
			// both ends report the same cable, often with other names for the ports
			const reported = [...cables.values()].some(
				(cable) => cable.a === to && cable.b === from && (samePort(cable.bPort, neighbour.port) || samePort(cable.aPort, neighbour.remotePort))
			);
			if (!reported)
				cables.set([from, neighbour.port, to].join('|'), {
					a: from,
					aPort: neighbour.port,
					b: to,
					bPort: neighbour.remotePort
				});
		}
	}

	// how far each device is from the core, so a connection points towards it
	const distance = new Map<string, number>();
	const near = new Map<string, Set<string>>();
	for (const { a, b } of cables.values()) {
		near.set(a, (near.get(a) ?? new Set()).add(b));
		near.set(b, (near.get(b) ?? new Set()).add(a));
	}
	for (const root of devices.keys()) {
		if (distance.has(root)) continue;
		distance.set(root, 0);
		const queue = [root];
		for (let ref = queue.shift(); ref; ref = queue.shift())
			for (const next of near.get(ref) ?? [])
				if (!distance.has(next)) {
					distance.set(next, distance.get(ref)! + 1);
					queue.push(next);
				}
	}

	const items: Item[] = [];
	const links: Link[] = [];
	for (const { ref, reading, neighbour } of devices.values()) {
		if (reading) {
			items.push({
				ref,
				category: categories.switches,
				name: reading.name,
				identifiers: defined({ serial_number: reading.serial, mac_address: reading.mac }),
				fields: {
					management_address: reading.address,
					model: reading.model ?? null,
					software: reading.description?.slice(0, 500) ?? null
				}
			});
			for (const port of categories.ports ? reading.ports : []) {
				const part = `${ref}/port/${port.index}`;
				items.push({
					ref: part,
					category: categories.ports,
					name: `${reading.name} ${port.name}`,
					fields: {
						port_status: port.status ?? null,
						port_speed: port.speed ?? null,
						port_description: port.alias ?? null
					}
				});
				links.push({ from: part, to: ref, type: 'part_of', key: 'switch' });
			}
		} else if (neighbour)
			items.push({
				ref,
				category: categories.neighbours,
				name: neighbour.name ?? neighbour.address ?? neighbour.mac!,
				identifiers: defined({ mac_address: neighbour.mac }),
				fields: {
					management_address: neighbour.address ?? null,
					software: neighbour.description?.slice(0, 500) ?? null
				}
			});
	}
	for (const cable of cables.values()) {
		const [farA, farB] = [distance.get(cable.a)!, distance.get(cable.b)!];
		const outward = farA > farB || (farA === farB && cable.a > cable.b);
		const [from, fromPort, to, toPort] = outward
			? [cable.a, cable.aPort, cable.b, cable.bPort]
			: [cable.b, cable.bPort, cable.a, cable.aPort];
		links.push({
			from,
			to,
			type: 'network.connected_to',
			key: `${toPort} at ${to}`.slice(0, 200),
			properties: defined({ local_port: fromPort, remote_port: toPort }),
			group: 'Uplinks'
		});
	}
	return { items, links };
}

/** `Gi1/0/1` and `GigabitEthernet1/0/1` are one port. */
export function samePort(a: string, b: string) {
	const parts = (name: string) => /^([a-z-]*)\s*(.*)$/i.exec(name.trim().toLowerCase())!;
	const [, kindA = '', numberA] = parts(a);
	const [, kindB = '', numberB] = parts(b);
	if (!a || !b || numberA !== numberB) return false;
	return kindA.startsWith(kindB.slice(0, 2)) && kindB.startsWith(kindA.slice(0, 2));
}
