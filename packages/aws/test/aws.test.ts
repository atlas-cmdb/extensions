import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { discover } from '../server/discover.js';
import { REGIONS } from '../server/regions.js';
import { signed } from '../server/sign.js';
import { parse, value } from '../server/xml.js';

const instance = (id: string, state: string, name?: string) => `<item><reservationId>r</reservationId><instancesSet><item>
	<instanceId>${id}</instanceId><instanceState><code>16</code><name>${state}</name></instanceState><instanceType>t3.micro</instanceType>
	<privateIpAddress>10.0.0.5</privateIpAddress><vpcId>vpc-1</vpcId>${name ? `<tagSet><item><key>Name</key><value>${name}</value></item></tagSet>` : '<tagSet/>'}
	</item></instancesSet></item>`;
const answers: Record<string, string> = {
	GetCallerIdentity: '<GetCallerIdentityResponse><GetCallerIdentityResult><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>',
	DescribeVpcs: '<?xml version="1.0"?><DescribeVpcsResponse xmlns="http://ec2"><vpcSet><item><vpcId>vpc-1</vpcId><cidrBlock>10.0.0.0/16</cidrBlock><tagSet><item><key>Name</key><value>main &amp; only</value></item></tagSet></item></vpcSet></DescribeVpcsResponse>',
	DescribeInstances: `<R><reservationSet>${instance('i-1', 'running', 'web')}${instance('i-2', 'terminated')}</reservationSet><nextToken>more</nextToken></R>`,
	'DescribeInstances more': `<R><reservationSet>${instance('i-3', 'stopped')}</reservationSet></R>`,
	DescribeDBInstances: '<R><DescribeDBInstancesResult><DBInstances><DBInstance><DBInstanceIdentifier>orders</DBInstanceIdentifier><DBInstanceArn>arn:db</DBInstanceArn><DBInstanceStatus>available</DBInstanceStatus><Engine>postgres</Engine><EngineVersion>16.3</EngineVersion><DBSubnetGroup><VpcId>vpc-1</VpcId></DBSubnetGroup></DBInstance></DBInstances></DescribeDBInstancesResult></R>',
	DescribeLoadBalancers: '<R><DescribeLoadBalancersResult><LoadBalancers><member><LoadBalancerArn>arn:lb</LoadBalancerArn><LoadBalancerName>front</LoadBalancerName><VpcId>vpc-1</VpcId><Type>application</Type></member></LoadBalancers></DescribeLoadBalancersResult></R>'
};
const settings = {
	'access-key-id': 'id', 'secret-access-key': 'secret', regions: ['eu-west-1'], 'instance-category': 'i',
	'database-category': 'd', 'balancer-category': 'b', 'network-category': 'n', 'account-category': 'a'
};

describe('AWS', () => {
	it('signs as the AWS documentation does', () => {
		// "get-vanilla-query-order-key-case" of the published Signature Version 4 test suite
		const { headers } = signed('example.amazonaws.com', 'service', 'us-east-1', { Param2: 'value2', Param1: 'value1' },
			{ id: 'AKIDEXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }, new Date('2015-08-30T12:36:00Z'));
		expect(headers.authorization).toContain('Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500');
	});

	it('reads XML', () => {
		expect(value(parse('<a x="1"><b/><c>1 &lt; 2 &#x41;</c></a>'), 'c')).toBe('1 < 2 A');
		expect(() => parse('<a><b></a>')).toThrow();
		expect(() => parse('oops')).toThrow();
	});

	it('registers an account, and leaves it alone when a list fails', async () => {
		const atlas = fakeAtlas({ switched: ['i'] });
		let broken = '';
		const ctx = () => ({
			...atlas.ctx(settings),
			fetch: async (url: string) => {
				const query = new URL(url).searchParams;
				const action = [query.get('Action'), query.get('NextToken')].filter(Boolean).join(' ');
				return action === broken
					? new Response('<Error><Message>You are not authorized</Message></Error>', { status: 403 })
					: new Response(answers[action]);
			}
		});
		await discover(ctx());
		const drawn = atlas.drawn();
		expect(drawn).toEqual([
			'front -hosted_on-> main & only', 'i-3 -hosted_on-> main & only', 'main & only -part_of-> AWS 123456789012',
			'orders -hosted_on-> main & only', 'web -hosted_on-> main & only'
		]);
		expect(atlas.asset('i-3')!.state).toBe('INACTIVE');
		expect(atlas.asset('web')!.data).toMatchObject({ 'aws.size': 't3.micro', 'aws.resource_id': 'i-1' });
		broken = 'DescribeDBInstances';
		await expect(discover(ctx())).rejects.toThrow('DescribeDBInstances in eu-west-1 answered 403: You are not authorized');
		expect(atlas.drawn()).toEqual(drawn);
	});

	it('knows its regions', async () => {
		const { scopes } = JSON.parse(readFileSync(new URL('../atlas-extension.json', import.meta.url), 'utf8'));
		for (const region of REGIONS)
			for (const service of ['ec2', 'rds', 'elasticloadbalancing'])
				expect(scopes).toContain(`net:host:${service}.${region}.amazonaws.com:443`);
		await expect(discover(fakeAtlas().ctx({ ...settings, regions: ['mars-1'] }))).rejects.toThrow('mars-1');
	});
});
