import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { discover } from '../server/discover.js';

const categories = { 'vm-category': 'vms', 'host-category': 'hosts', 'cluster-category': 'clusters' };
/** Answers by `METHOD path`; anything else is a 404. */
function web(answers: Record<string, unknown>) {
	const calls: string[] = [];
	const agent = (_action: string, { url, method, headers }: any, { credential }: any) => {
		const { host, pathname, search } = new URL(url);
		const key = `${method} ${pathname}${search}`;
		calls.push(`${host} ${key}${credential ? ` as ${credential}` : ''}${headers['vmware-api-session-id'] ? ' in session' : ''}`);
		const answer = answers[key];
		if (answer === undefined) return [{ status: 404, body: 'no' }];
		if (answer === 'huge') return [{ status: 200, body: '{', truncated: true }];
		return [{ status: 200, body: answer === null ? '' : JSON.stringify(answer) }];
	};
	return { agent, calls, answers };
}

describe('Proxmox', () => {
	const vm = (vmid: number, node: string, status: string, more = {}) => ({
		type: 'qemu', vmid, name: `vm-${vmid}`, node, status, maxcpu: 2, maxmem: 4 * 2 ** 30, template: 0, ...more
	});
	const pve = () =>
		web({
			'GET /api2/json/cluster/status': { data: [
				{ type: 'cluster', name: 'prod' }, { type: 'node', name: 'pve1', online: 1 }, { type: 'node', name: 'pve2', online: 0 }
			] },
			'GET /api2/json/cluster/resources?type=vm': { data: [
				vm(100, 'pve1', 'running'), vm(101, 'pve1', 'stopped'), vm(102, 'pve2', 'unknown'),
				vm(900, 'pve1', 'stopped', { template: 1 }), { ...vm(200, 'pve1', 'running'), type: 'lxc' }
			] },
			'GET /api2/json/nodes/pve1/qemu/100/config': { data: {
				net0: 'virtio=BC:24:11:AA:BB:01,bridge=vmbr0', smbios1: 'uuid=0A1B2C3D-0000-4000-8000-000000000001'
			} },
			'GET /api2/json/nodes/pve1/lxc/200/config': { data: { net0: 'name=eth0,bridge=vmbr0,hwaddr=BC:24:11:AA:BB:02' } }
		});
	const settings = { ...categories, proxmox: ['https://pve1:8006'], 'proxmox-credential': 'pve' };

	it('registers the cluster, its nodes and machines, and follows a migration', async () => {
		const { agent, calls, answers } = pve();
		const atlas = fakeAtlas({ agent, switched: ['vms'] });
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toEqual([
			'pve1 -part_of-> prod', 'pve2 -part_of-> prod', 'vm-100 -hosted_on-> pve1',
			'vm-101 -hosted_on-> pve1', 'vm-102 -hosted_on-> pve2', 'vm-200 -hosted_on-> pve1'
		]);
		expect(atlas.asset('vm-900')).toBeUndefined();
		expect(['vm-100', 'vm-101', 'vm-102', 'pve2'].map((name) => atlas.asset(name)!.state)).toEqual(['ACTIVE', 'INACTIVE', 'ACTIVE', 'INACTIVE']);
		expect(atlas.asset('vm-100')!.data).toEqual({
			mac_address: 'bc:24:11:aa:bb:01', system_uuid: '0a1b2c3d-0000-4000-8000-000000000001',
			'hypervisors.platform': 'Proxmox VE', 'hypervisors.cpus': 2, 'hypervisors.memory': 4, 'hypervisors.power': 'On'
		});
		expect(atlas.asset('vm-200')!.data.mac_address).toBe('bc:24:11:aa:bb:02');
		expect(calls.every((call) => call.endsWith(' as pve'))).toBe(true);

		const resources = (answers['GET /api2/json/cluster/resources?type=vm'] as any).data;
		resources[0].node = 'pve2';
		calls.length = 0;
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toContain('vm-100 -hosted_on-> pve2');
		expect(atlas.drawn()).not.toContain('vm-100 -hosted_on-> pve1');
		// identifiers are looked up once
		expect(calls).toHaveLength(2);

		// its node went offline: Proxmox only knows the number
		resources[1] = { type: 'qemu', vmid: 101, node: 'pve1', status: 'unknown' };
		resources.push({ type: 'qemu', vmid: 103, node: 'pve1', status: 'unknown' });
		await discover(atlas.ctx(settings));
		expect(atlas.asset('vm-101')).toMatchObject({ state: 'INACTIVE', data: { 'hypervisors.cpus': 2 } });
		expect(atlas.asset('VM 103')).toBeUndefined();
	});

	it('reads a large cluster per node, unless a node is offline', async () => {
		const { agent, answers } = pve();
		answers['GET /api2/json/cluster/resources?type=vm'] = 'huge';
		const atlas = fakeAtlas({ agent });
		await expect(discover(atlas.ctx(settings))).rejects.toThrow('No source could be read');
		expect(atlas.log[0]).toContain('pve2 is offline');
		(answers['GET /api2/json/cluster/status'] as any).data[2].online = 1;
		Object.assign(answers, {
			'GET /api2/json/nodes/pve1/qemu': { data: [{ vmid: 100, name: 'vm-100', status: 'running', cpus: 2 }] },
			'GET /api2/json/nodes/pve1/lxc': { data: [] },
			'GET /api2/json/nodes/pve2/qemu': { data: [] },
			'GET /api2/json/nodes/pve2/lxc': { data: [{ vmid: '200', name: 'ct', status: 'stopped' }] }
		});
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toContain('ct -hosted_on-> pve2');
	});
});

describe('vSphere', () => {
	const settings = { ...categories, vsphere: ['vcenter.example own-login'], 'vsphere-credential': 'common' };
	it('uses one session, and ends it', async () => {
		const { agent, calls } = web({
			'POST /api/session': 'token', 'DELETE /api/session': null,
			'GET /api/vcenter/cluster': [{ cluster: 'domain-c1', name: 'Prod' }],
			'GET /api/vcenter/host': [
				{ host: 'host-1', name: 'esx1', connection_state: 'CONNECTED', power_state: 'POWERED_ON' },
				{ host: 'host-2', name: 'esx2', connection_state: 'NOT_RESPONDING' }
			],
			'GET /api/vcenter/host?clusters=domain-c1': [{ host: 'host-1', name: 'esx1' }],
			'GET /api/vcenter/vm?hosts=host-1': [
				{ vm: 'vm-1', name: 'web', power_state: 'POWERED_ON', cpu_count: 4, memory_size_MiB: 8192 }
			],
			'GET /api/vcenter/vm?hosts=host-2': [{ vm: 'vm-2', name: 'db', power_state: 'SUSPENDED' }],
			'GET /api/vcenter/vm/vm-1': {
				identity: { bios_uuid: '420A-X' }, nics: { 4000: { mac_address: '00:50:56:00:00:01' } }
			}
		});
		const atlas = fakeAtlas({ agent, switched: ['vms'] });
		await discover(atlas.ctx(settings));
		expect(atlas.drawn()).toEqual(['db -hosted_on-> esx2', 'esx1 -part_of-> Prod', 'web -hosted_on-> esx1']);
		expect(atlas.asset('web')!.data).toMatchObject({ mac_address: '00:50:56:00:00:01', 'hypervisors.memory': 8 });
		expect(atlas.asset('db')!.state).toBe('INACTIVE');
		expect(calls[0]).toBe('vcenter.example POST /api/session as own-login');
		expect(calls.slice(1).every((call) => call.endsWith(' in session'))).toBe(true);
		expect(calls.at(-1)).toContain('DELETE /api/session');
	});

	it('changes nothing when a list can not be read', async () => {
		const { agent } = web({ 'POST /api/session': 'token', 'GET /api/vcenter/cluster': [], 'GET /api/vcenter/host': [] });
		const atlas = fakeAtlas({ agent });
		await expect(discover(atlas.ctx(settings))).rejects.toThrow();
		expect(atlas.log[0]).toContain('No hosts are visible');
		expect(atlas.assets.size).toBe(0);
	});
});
