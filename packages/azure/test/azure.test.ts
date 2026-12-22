import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { discover } from '../server/discover.js';

const SUB = '/subscriptions/s1';
const row = (type: string, name: string, more = {}) => ({
	id: `${SUB}/rg/${name}`, name, type, location: 'westeurope', subscriptionId: 'S1', ...more
});
const settings = {
	'tenant-id': 't', 'client-id': 'c', 'client-secret': 's', 'instance-category': 'i',
	'database-category': 'd', 'balancer-category': 'b', 'network-category': 'n', 'account-category': 'a'
};

function azure(subscriptions: unknown[]) {
	const atlas = fakeAtlas({ switched: ['i'] });
	const resources = [
		row('microsoft.compute/virtualmachines', 'web', { size: 'Standard_B2s', state: 'PowerState/running' }),
		row('microsoft.compute/virtualmachines', 'old', { state: 'PowerState/deallocated' }),
		row('microsoft.network/networkinterfaces', 'card', { machine: `${SUB}/rg/web`, subnet: `${SUB}/rg/vnet/subnets/a`, address: '10.0.0.4' }),
		row('microsoft.network/virtualnetworks', 'vnet', { address: '10.0.0.0/16' }),
		row('microsoft.sql/servers/databases', 'master', { id: `${SUB}/servers/sql1/databases/master` }),
		row('microsoft.sql/servers/databases', 'orders', { id: `${SUB}/servers/sql1/databases/orders` }),
		row('microsoft.dbforpostgresql/flexibleservers', 'pg', { state: 'Ready', version: '16', subnet: `${SUB}/rg/vnet/subnets/b` })
	];
	const calls: { url: string; authorization?: string }[] = [];
	const fetch = async (url: string, init: any) => {
		calls.push({ url, authorization: init.headers.authorization });
		if (url.includes('login.')) return Response.json({ access_token: 'bearer' });
		const { query, options } = JSON.parse(init.body);
		if (query.startsWith('resourcecontainers')) return Response.json({ data: subscriptions });
		return options.$skipToken
			? Response.json({ data: resources.slice(3) })
			: Response.json({ data: resources.slice(0, 3), $skipToken: 'next' });
	};
	return { atlas, calls, run: () => discover({ ...atlas.ctx(settings), fetch }) };
}

describe('Azure', () => {
	it('registers subscriptions with what runs in them', async () => {
		const { atlas, calls, run } = azure([{ id: SUB, name: 'Production', type: 'x', subscriptionId: 's1' }]);
		await run();
		expect(atlas.drawn()).toEqual(['pg -hosted_on-> vnet', 'vnet -part_of-> Production', 'web -hosted_on-> vnet']);
		expect([...atlas.assets.values()].map(({ name }) => name).sort()).toEqual(['Production', 'old', 'pg', 'sql1/orders', 'vnet', 'web']);
		expect(atlas.asset('old')!.state).toBe('INACTIVE');
		expect(atlas.asset('web')!.data).toMatchObject({ 'azure.address': '10.0.0.4', 'azure.size': 'Standard_B2s' });
		expect(calls.slice(1).every(({ authorization }) => authorization === 'Bearer bearer')).toBe(true);
	});

	it('does not take a missing role for an empty subscription', async () => {
		const { run } = azure([]);
		await expect(run()).rejects.toThrow('give the app the role Reader');
	});
});
