import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { discover } from '../server/discover.js';
import { read, words, type Row } from '../server/snmp.js';
import { samePort, topology } from '../server/topology.js';

/** A device as rows of its SNMP tables; the walk returns those under the root. */
type Peer = { port: number; mac?: string; name?: string; remote: string };
function device(name: string, mac: string, peers: Peer[], more: Row[] = []): Row[] {
	const hex = (value: string) => ({ value: value.replaceAll(':', ''), encoding: 'hex' as const });
	const L = '.1.0.8802.1.1.2.1';
	return [
		{ oid: '.1.3.6.1.2.1.1.1.0', value: 'Switch OS 1' },
		{ oid: '.1.3.6.1.2.1.1.5.0', value: name },
		{ oid: '.1.3.6.1.2.1.47.1.1.1.1.5.1001', value: 3 },
		{ oid: '.1.3.6.1.2.1.47.1.1.1.1.11.1001', value: `SER-${name}` },
		{ oid: '.1.3.6.1.2.1.47.1.1.1.1.13.1001', value: 'C9300' },
		{ oid: `${L}.3.1.0`, value: 4 },
		{ oid: `${L}.3.2.0`, ...hex(mac) },
		...[1, 2, 3].flatMap((port): Row[] => [
			{ oid: `.1.3.6.1.2.1.31.1.1.1.1.${port}`, value: `Gi1/0/${port}` },
			{ oid: `.1.3.6.1.2.1.2.2.1.3.${port}`, value: port === 3 ? 53 : 6 },
			{ oid: `.1.3.6.1.2.1.2.2.1.8.${port}`, value: port === 1 ? 1 : 2 },
			{ oid: `.1.3.6.1.2.1.31.1.1.1.15.${port}`, value: 1000 },
			{ oid: `${L}.3.7.1.2.${port}`, value: 5 },
			{ oid: `${L}.3.7.1.3.${port}`, value: `Gi1/0/${port}` }
		]),
		...peers.flatMap(({ port, mac, name, remote }, i): Row[] => [
			{ oid: `${L}.4.1.1.4.0.${port}.${i}`, value: mac ? 4 : 7 },
			{ oid: `${L}.4.1.1.5.0.${port}.${i}`, ...(mac ? hex(mac) : { value: name! }) },
			{ oid: `${L}.4.1.1.6.0.${port}.${i}`, value: 5 },
			{ oid: `${L}.4.1.1.7.0.${port}.${i}`, value: remote },
			{ oid: `${L}.4.1.1.9.0.${port}.${i}`, value: name ?? '' },
			{ oid: `${L}.4.2.1.3.0.${port}.${i}.1.4.10.0.0.${port}`, value: 2 }
		]),
		...more
	];
}
const CORE = '00:aa:00:00:00:01';
const EDGE = '00:aa:00:00:00:02';
const network = () => ({
	'10.0.0.250': device('core.example', CORE, [
		{ port: 1, mac: EDGE, name: 'edge', remote: 'GigabitEthernet1/0/1' },
		{ port: 2, mac: EDGE, name: 'edge', remote: 'GigabitEthernet1/0/2' }
	]),
	'10.0.0.251': device('edge', EDGE, [
		{ port: 1, mac: CORE, name: 'core.example', remote: 'Gi1/0/1' },
		{ port: 2, mac: CORE, name: 'core.example', remote: 'Gi1/0/2' },
		{ port: 3, name: 'printer', remote: 'eth0' }
	])
});
const walkOf = (rows: Row[]) => async (oid: string) => rows.filter((row) => row.oid.startsWith(`.${oid}.`));

describe('reading a device', () => {
	it('reads its identity, ports and neighbours', async () => {
		const reading = await read('10.0.0.250', walkOf(network()['10.0.0.250']), true);
		expect(reading).toMatchObject({ name: 'core.example', model: 'C9300', serial: 'SER-core.example', mac: CORE });
		expect(reading.ports).toEqual([
			{ index: '1', name: 'Gi1/0/1', alias: undefined, status: 'Up', speed: 1000 },
			{ index: '2', name: 'Gi1/0/2', alias: undefined, status: 'Down', speed: 1000 }
		]);
		expect(reading.neighbours[0]).toEqual({
			port: 'Gi1/0/1', name: 'edge', mac: EDGE, address: '10.0.0.1', remotePort: 'GigabitEthernet1/0/1', description: undefined
		});
	});

	it('reads a MAC address that happens to be readable text, and CDP once', async () => {
		const rows = device('sw', CORE, [{ port: 1, mac: EDGE, name: 'edge', remote: 'x' }], [
			{ oid: '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.1.1', value: 'edge.example' },
			{ oid: '.1.3.6.1.4.1.9.9.23.1.2.1.1.6.2.1', value: 'phone(FOC123)' },
			{ oid: '.1.3.6.1.4.1.9.9.23.1.2.1.1.4.2.1', value: '0a000009', encoding: 'hex' },
			{ oid: '.1.3.6.1.4.1.9.9.23.1.2.1.1.7.2.1', value: 'Port 1' }
		]).map((row) => (row.oid.endsWith('.3.2.0') ? { oid: row.oid, value: 'ABCDEF' } : row));
		const reading = await read('a', walkOf(rows), false);
		expect(reading.mac).toBe('41:42:43:44:45:46');
		expect(reading.neighbours.map(({ name, address }) => [name, address])).toEqual([['edge', '10.0.0.1'], ['phone', '10.0.0.9']]);
		expect(reading.ports).toEqual([]);
		expect(words({ oid: '', value: '\u0000 \u0000' })).toBeUndefined();
	});
});

describe('topology', () => {
	it('knows long and short port names', () => {
		expect(samePort('Gi1/0/1', 'GigabitEthernet1/0/1')).toBe(true);
		expect(samePort('Gi1/0/1', 'Gi1/0/11')).toBe(false);
		expect(samePort('Te1/0/1', 'Gi1/0/1')).toBe(false);
		expect(samePort('', '')).toBe(false);
	});

	it('draws each cable once, towards the core, with redundant uplinks together', async () => {
		const read1 = async (address: '10.0.0.250' | '10.0.0.251') => read(address, walkOf(network()[address]), false);
		const { items, links } = topology([await read1('10.0.0.250'), await read1('10.0.0.251')], { switches: 's', neighbours: 'n' });
		expect(items.map(({ ref }) => ref)).toEqual(['device/10.0.0.250', 'device/10.0.0.251', 'neighbour/printer']);
		expect(links.map(({ from, to, properties }) => [from, to, properties!.remote_port])).toEqual([
			['device/10.0.0.251', 'device/10.0.0.250', 'Gi1/0/1'],
			['device/10.0.0.251', 'device/10.0.0.250', 'Gi1/0/2'],
			['neighbour/printer', 'device/10.0.0.251', 'Gi1/0/3']
		]);
		expect(new Set(links.map(({ key }) => key)).size).toBe(3);
	});
});

describe('discover', () => {
	const settings = {
		switches: ['10.0.0.250', '10.0.0.251 other'], credential: 'snmp',
		'switch-category': 's', 'neighbour-category': 'n', 'port-category': 'p'
	};
	it('registers the network and keeps it when a switch does not answer', async () => {
		const rows: Record<string, Row[]> = network();
		const atlas = fakeAtlas({
			switched: ['s'],
			agent: (_action, { target, root_oid }) => {
				if (!rows[target]) throw new Error('request timeout');
				return rows[target]!.filter((row) => row.oid.startsWith(`.${root_oid}.`));
			}
		});
		await discover(atlas.ctx(settings));
		const drawn = atlas.drawn();
		expect(drawn).toEqual([
			'core.example Gi1/0/1 -part_of-> core.example', 'core.example Gi1/0/2 -part_of-> core.example',
			'edge -network.connected_to-> core.example', 'edge -network.connected_to-> core.example',
			'edge Gi1/0/1 -part_of-> edge', 'edge Gi1/0/2 -part_of-> edge',
			'printer -network.connected_to-> edge'
		]);
		expect([...atlas.groups.values()].map(({ label }) => label)).toEqual(['Uplinks']);
		expect(atlas.asset('edge')!.data).toMatchObject({ serial_number: 'SER-edge', 'network.model': 'C9300' });
		expect(new Set(atlas.jobs.map(({ params, input }) => `${params.target} ${input.credential}`))).toEqual(
			new Set(['10.0.0.250 snmp', '10.0.0.251 other'])
		);

		delete rows['10.0.0.250'];
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toEqual(drawn);
		expect(atlas.log.join('\n')).toContain('10.0.0.250: request timeout; using what it said on');
		delete rows['10.0.0.251'];
		await expect(discover(atlas.ctx(settings))).rejects.toThrow('No device answered');
	});
});
