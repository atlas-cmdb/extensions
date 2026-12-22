import { ExtensionError, type JobContext } from '@atlas-cmdb/extension-sdk/server';
import { answerOf, list, syncCloud, text, type CloudItem } from '@atlas-cmdb/discovery';
import { REGIONS } from './regions.js';
import { signed, type Keys } from './sign.js';
import { entries, find, parse, value, type Element } from './xml.js';

type Call = (host: string, service: string, region: string, params: Record<string, string>) => Promise<Element>;

const caller =
	(ctx: JobContext, keys: Keys): Call =>
	async (host, service, region, params) => {
		const { url, headers } = signed(host, service, region, params, keys);
		return parse(await answerOf(await ctx.fetch(url, { headers }), `${params.Action} in ${region}`));
	};

/** Every page of a list; `token` finds where the next page starts. */
async function pages(read: (next?: string) => Promise<Element>, token: (page: Element) => string | undefined) {
	const found: Element[] = [];
	let next: string | undefined;
	do {
		const page = await read(next);
		found.push(page);
		next = token(page);
	} while (next);
	return found;
}

const tag = (row: Element, name: string) =>
	value(entries(row, 'tagSet').find((entry) => value(entry, 'key') === name), 'value');

async function readRegion(call: Call, region: string, account: string): Promise<CloudItem[]> {
	const api = (service: string, version: string) => (Action: string, params: Record<string, string> = {}) =>
		call(`${service}.${region}.amazonaws.com`, service, region, { Action, Version: version, ...params });
	const ec2 = api('ec2', '2016-11-15');
	const rds = api('rds', '2014-10-31');
	const elb = api('elasticloadbalancing', '2015-12-01');
	const nextToken = (page: Element) => value(page, 'nextToken');
	const [vpcs, instances, databases, balancers] = await Promise.all([
		pages((next) => ec2('DescribeVpcs', next ? { NextToken: next } : {}), nextToken),
		pages((next) => ec2('DescribeInstances', { MaxResults: '1000', ...(next ? { NextToken: next } : {}) }), nextToken),
		pages(
			(next) => rds('DescribeDBInstances', next ? { Marker: next } : {}),
			(page) => value(page, 'DescribeDBInstancesResult', 'Marker')
		),
		pages(
			(next) => elb('DescribeLoadBalancers', next ? { Marker: next } : {}),
			(page) => value(page, 'DescribeLoadBalancersResult', 'NextMarker')
		)
	]);

	const found: CloudItem[] = [];
	for (const row of vpcs.flatMap((page) => entries(page, 'vpcSet'))) {
		const ref = value(row, 'vpcId')!;
		found.push({
			ref,
			what: 'network',
			name: tag(row, 'Name') ?? ref,
			on: account,
			kind: 'VPC',
			region,
			address: value(row, 'cidrBlock')
		});
	}
	for (const row of instances.flatMap((page) =>
		entries(page, 'reservationSet').flatMap((reservation) => entries(reservation, 'instancesSet'))
	)) {
		const ref = value(row, 'instanceId')!;
		const state = value(row, 'instanceState', 'name');
		// listed for about an hour after it is gone
		if (state === 'terminated' || state === 'shutting-down') continue;
		found.push({
			ref,
			what: 'instance',
			name: tag(row, 'Name') ?? ref,
			on: value(row, 'vpcId'),
			running: state === 'running' || state === 'pending',
			kind: 'EC2 instance',
			region,
			size: value(row, 'instanceType'),
			address: value(row, 'privateIpAddress')
		});
	}
	for (const row of databases.flatMap((page) => entries(page, 'DescribeDBInstancesResult', 'DBInstances'))) {
		const status = value(row, 'DBInstanceStatus');
		if (status === 'deleting') continue;
		found.push({
			ref: value(row, 'DBInstanceArn')!,
			what: 'database',
			name: value(row, 'DBInstanceIdentifier')!,
			on: value(row, 'DBSubnetGroup', 'VpcId'),
			running: status !== 'stopped' && status !== 'stopping',
			kind: 'RDS database',
			region,
			size: value(row, 'DBInstanceClass'),
			address: value(row, 'Endpoint', 'Address'),
			engine: [value(row, 'Engine'), value(row, 'EngineVersion')].filter(Boolean).join(' ')
		});
	}
	for (const row of balancers.flatMap((page) => entries(page, 'DescribeLoadBalancersResult', 'LoadBalancers')))
		found.push({
			ref: value(row, 'LoadBalancerArn')!,
			what: 'balancer',
			name: value(row, 'LoadBalancerName')!,
			on: value(row, 'VpcId'),
			kind: `Load balancer (${value(row, 'Type') ?? 'unknown'})`,
			region,
			address: value(row, 'DNSName')
		});
	return found;
}

export async function discover(ctx: JobContext) {
	const { settings } = ctx;
	const regions = list(settings, 'regions').map((region) => region.toLowerCase());
	const unknown = regions.filter((region) => !REGIONS.includes(region));
	if (unknown.length) throw new ExtensionError(422, `Not a supported region: ${unknown.join(', ')}`);
	if (!regions.length) throw new ExtensionError(422, 'Enter at least one region');
	const call = caller(ctx, { id: text(settings, 'access-key-id') ?? '', secret: text(settings, 'secret-access-key') ?? '' });
	const identity = await call('sts.amazonaws.com', 'sts', 'us-east-1', {
		Action: 'GetCallerIdentity',
		Version: '2011-06-15'
	});
	const account = value(find(identity, 'GetCallerIdentityResult'), 'Account');
	if (!account) throw new Error('AWS did not say which account this is');
	const found: CloudItem[] = [{ ref: account, what: 'account', name: `AWS ${account}`, kind: 'AWS account' }];
	// all or nothing: with a region missing, its assets would count as gone
	for (const region of regions) found.push(...(await readRegion(call, region, account)));
	return syncCloud(ctx, 'aws', `aws:${account}`, found);
}
