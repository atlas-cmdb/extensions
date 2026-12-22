import type { AtlasClient } from '@atlas-cmdb/extension-sdk/server';
import { mac, serial } from '@atlas-cmdb/discovery';

/** One value of an agent's `snmp.walk`. Bytes that are not text arrive as hex. */
export type Row = { oid: string; type?: string; value: string | number | null; encoding?: 'hex' };

export type Port = {
	index: string;
	name: string;
	alias?: string;
	status?: string;
	/** Mbit/s */
	speed?: number;
};
export type Neighbour = {
	/** the port of the device that was read */
	port: string;
	name?: string;
	mac?: string;
	address?: string;
	remotePort: string;
	description?: string;
};
export type Reading = {
	address: string;
	name: string;
	description?: string;
	model?: string;
	serial?: string;
	mac?: string;
	ports: Port[];
	neighbours: Neighbour[];
};

const SYSTEM = '1.3.6.1.2.1.1';
const ENTITY = '1.3.6.1.2.1.47.1.1.1.1';
const IF = '1.3.6.1.2.1.2.2.1';
const IFX = '1.3.6.1.2.1.31.1.1.1';
const LLDP_LOCAL = '1.0.8802.1.1.2.1.3';
const LLDP_REMOTE = '1.0.8802.1.1.2.1.4';
const CDP = '1.3.6.1.4.1.9.9.23.1.2.1.1';
const CHASSIS = 3;
const MAX_ROWS = 10_000;

export const bytes = (row: Row) =>
	row.encoding === 'hex' ? Buffer.from(String(row.value), 'hex') : Buffer.from(String(row.value ?? ''), 'utf8');
export const words = (row: Row | undefined): string | undefined => {
	if (!row || row.value === null) return undefined;
	const text = row.encoding === 'hex' ? bytes(row).toString('latin1') : String(row.value);
	return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || undefined;
};
const macOf = (row: Row | undefined) => (row && bytes(row).length === 6 ? mac(bytes(row).toString('hex')) : undefined);
const ipv4 = (value: Buffer) =>
	value.length === 4 && value.some((part) => part) ? [...value].join('.') : undefined;

/** The rows of one table by column and then by index. */
export function table(rows: Row[], root: string) {
	const columns = new Map<string, Map<string, Row>>();
	for (const row of rows) {
		const oid = row.oid.replace(/^\./, '');
		if (!oid.startsWith(`${root}.`)) continue;
		const [column, ...index] = oid.slice(root.length + 1).split('.');
		if (!columns.has(column!)) columns.set(column!, new Map());
		columns.get(column!)!.set(index.join('.'), row);
	}
	return (column: number) => columns.get(String(column)) ?? new Map<string, Row>();
}

/** How a chassis or port names itself: as a MAC address, an address or text. */
function identity(subtype: number, row: Row | undefined, kinds: { mac: number; address: number }) {
	if (!row) return {};
	if (subtype === kinds.mac) return { mac: macOf(row) ?? mac(words(row)) };
	// a network address starts with a byte for its family; 1 is IPv4
	if (subtype === kinds.address && bytes(row)[0] === 1) return { address: ipv4(bytes(row).subarray(1)) };
	return { text: words(row) };
}

export type Walk = (oid: string) => Promise<Row[]>;

export const agentWalk = (
	api: AtlasClient,
	target: string,
	options: { credential?: string; tags: string[] }
): Walk => {
	const [host, port] = target.split(':');
	return async (root_oid) => {
		const { results } = await api.agents.run<Row>(
			'snmp.walk',
			{ target: host, ...(port ? { port: Number(port) } : {}), root_oid, max_rows: MAX_ROWS, timeout_ms: 5000 },
			{ ...options, timeoutSeconds: 120, ephemeral: true }
		);
		return results;
	};
};

export async function read(address: string, walk: Walk, withPorts: boolean): Promise<Reading> {
	// first alone: a device that does not answer costs one timeout, not ten
	const system = table(await walk(SYSTEM), SYSTEM);
	const [entity, names, local, remote, cdpRows, ...ports] = await Promise.all([
		Promise.all([5, 11, 13].map((column) => walk(`${ENTITY}.${column}`))).then((rows) => rows.flat()),
		walk(`${IFX}.1`),
		walk(LLDP_LOCAL),
		walk(LLDP_REMOTE),
		walk(CDP),
		...(withPorts ? [`${IF}.3`, `${IF}.8`, `${IFX}.15`, `${IFX}.18`].map(walk) : [])
	]);

	const parts = table(entity!, ENTITY);
	const chassis = [...parts(5)].find(([, row]) => Number(row.value) === CHASSIS)?.[0] ?? '1';
	const ifNames = table(names!, IFX)(1);
	const nameOfPort = (index: string) => words(ifNames.get(index)) ?? `port ${index}`;

	const localSystem = table(local!, LLDP_LOCAL);
	const chassisSubtype = Number(localSystem(1).get('0')?.value);
	const own = identity(chassisSubtype, localSystem(2).get('0'), { mac: 4, address: 5 });
	const localPorts = table(local!, `${LLDP_LOCAL}.7.1`);
	const lldpPort = (number: string) => {
		const id = identity(Number(localPorts(2).get(number)?.value), localPorts(3).get(number), { mac: 3, address: 4 });
		// port numbers are usually, but not always, interface indexes
		return id.text && !/^\d+$/.test(id.text)
			? id.text
			: (words(ifNames.get(number)) ?? words(localPorts(4).get(number)) ?? `port ${number}`);
	};

	const neighbours: Neighbour[] = [];
	const rows = table(remote!, `${LLDP_REMOTE}.1.1`);
	const managed = new Map<string, string>();
	for (const index of table(remote!, `${LLDP_REMOTE}.2.1`)(3).keys()) {
		// time mark, port, neighbour, family (1 = IPv4), length, address
		const [time, port, id, family, length, ...rest] = index.split('.');
		if (family === '1' && length === '4' && rest.length === 4) managed.set(`${time}.${port}.${id}`, rest.join('.'));
	}
	for (const [index, chassisRow] of rows(5)) {
		const chassisId = identity(Number(rows(4).get(index)?.value), chassisRow, { mac: 4, address: 5 });
		const port = identity(Number(rows(6).get(index)?.value), rows(7).get(index), { mac: 3, address: 4 });
		const name = words(rows(9).get(index)) ?? chassisId.text;
		if (!name && !chassisId.mac && !chassisId.address) continue;
		neighbours.push({
			port: lldpPort(index.split('.')[1] ?? ''),
			name,
			mac: chassisId.mac,
			address: managed.get(index) ?? chassisId.address,
			remotePort: port.text ?? words(rows(8).get(index)) ?? port.mac ?? '',
			description: words(rows(10).get(index))
		});
	}
	const cdp = table(cdpRows!, CDP);
	for (const [index, device] of cdp(6)) {
		const name = words(device);
		if (!name) continue;
		const port = nameOfPort(index.split('.')[0]!);
		const address = cdp(4).get(index);
		const found: Neighbour = {
			port,
			// `switch.example(SERIAL)` on NX-OS
			name: name.replace(/\([^)]*\)$/, ''),
			address: address && ipv4(bytes(address)),
			remotePort: words(cdp(7).get(index)) ?? '',
			description: words(cdp(8).get(index))
		};
		// devices that speak both are listed once
		if (!neighbours.some((other) => sameName(other.name, found.name))) neighbours.push(found);
	}

	const [types, status, speeds, aliases] = ports;
	return {
		address,
		name: words(system(5).get('0')) ?? address,
		description: words(system(1).get('0')),
		model: words(parts(13).get(chassis)),
		serial: serial(words(parts(11).get(chassis))),
		mac: own.mac,
		ports: types
			? [...table(types, IF)(3)]
					// physical ports: Ethernet in its old and new forms
					.filter(([, row]) => [6, 62, 69, 117].includes(Number(row.value)))
					.map(([index]) => ({
						index,
						name: nameOfPort(index),
						alias: words(table(aliases!, IFX)(18).get(index)),
						status: PORT_STATUS[Number(table(status!, IF)(8).get(index)?.value)],
						speed: Number(table(speeds!, IFX)(15).get(index)?.value) || undefined
					}))
			: [],
		neighbours
	};
}
const PORT_STATUS: Record<number, string> = { 1: 'Up', 2: 'Down', 3: 'Testing', 5: 'Dormant', 6: 'Not present', 7: 'Lower layer down' };

/** `sw-1.example.net` and `SW-1` are one device. Addresses are compared whole. */
export const shortName = (name: string) =>
	/^[\d.]+$/.test(name) ? name : name.trim().toLowerCase().split('.')[0]!;
export const sameName = (a?: string, b?: string) => !!a && !!b && shortName(a) === shortName(b);
