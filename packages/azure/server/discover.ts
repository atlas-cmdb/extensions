import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import { answerOf, syncCloud, text, type CloudItem } from '@atlas-cmdb/discovery';

type Row = {
	id: string;
	name: string;
	type: string;
	location?: string;
	subscriptionId: string;
	size?: string;
	version?: string;
	state?: string;
	address?: string;
	subnet?: string;
	machine?: string;
};

const TYPES: Record<string, { what: CloudItem['what']; kind: string }> = {
	'microsoft.compute/virtualmachines': { what: 'instance', kind: 'Virtual machine' },
	'microsoft.sql/servers/databases': { what: 'database', kind: 'SQL database' },
	'microsoft.dbforpostgresql/flexibleservers': { what: 'database', kind: 'PostgreSQL server' },
	'microsoft.dbformysql/flexibleservers': { what: 'database', kind: 'MySQL server' },
	'microsoft.documentdb/databaseaccounts': { what: 'database', kind: 'Cosmos DB account' },
	'microsoft.network/loadbalancers': { what: 'balancer', kind: 'Load balancer' },
	'microsoft.network/applicationgateways': { what: 'balancer', kind: 'Application gateway' },
	'microsoft.network/virtualnetworks': { what: 'network', kind: 'Virtual network' }
};
const CARD = 'microsoft.network/networkinterfaces';

const SUBSCRIPTIONS = `resourcecontainers
| where type =~ 'microsoft.resources/subscriptions'
| project id = tolower(id), name, type = tolower(type), subscriptionId
| order by id asc`;
const RESOURCES = `resources
| where type in~ (${[...Object.keys(TYPES), CARD].map((type) => `'${type}'`).join(', ')})
| extend ip = properties.ipConfigurations[0].properties, front = properties.frontendIPConfigurations[0].properties
| project id = tolower(id), name, type = tolower(type), location, subscriptionId,
	size = tostring(coalesce(properties.hardwareProfile.vmSize, sku.name)),
	version = tostring(properties.version),
	state = tostring(coalesce(properties.extended.instanceView.powerState.code, properties.state)),
	address = tostring(coalesce(ip.privateIPAddress, front.privateIPAddress, properties.addressSpace.addressPrefixes[0], properties.fullyQualifiedDomainName)),
	subnet = tolower(tostring(coalesce(ip.subnet.id, front.subnet.id, properties.gatewayIPConfigurations[0].properties.subnet.id, properties.network.delegatedSubnetResourceId))),
	machine = tolower(tostring(properties.virtualMachine.id))
| order by id asc`;

async function token(ctx: JobContext) {
	const tenant = text(ctx.settings, 'tenant-id') ?? '';
	const response = await ctx.fetch(
		`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
		{
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'client_credentials',
				client_id: text(ctx.settings, 'client-id') ?? '',
				client_secret: text(ctx.settings, 'client-secret') ?? '',
				scope: 'https://management.azure.com/.default'
			}).toString()
		}
	);
	return (JSON.parse(await answerOf(response, 'Signing in to Azure')) as { access_token: string }).access_token;
}

async function query(ctx: JobContext, bearer: string, kql: string) {
	const rows: Row[] = [];
	let next: string | undefined;
	do {
		const response = await ctx.fetch(
			'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
				body: JSON.stringify({
					query: kql,
					options: { resultFormat: 'objectArray', $top: 1000, ...(next ? { $skipToken: next } : {}) }
				})
			}
		);
		const page = JSON.parse(await answerOf(response, 'Azure Resource Graph')) as {
			data: Row[];
			$skipToken?: string;
			resultTruncated?: string;
		};
		rows.push(...page.data);
		next = page.$skipToken || undefined;
		if (!next && page.resultTruncated === 'true') throw new Error('Azure Resource Graph left out part of its answer');
	} while (next);
	return rows;
}

const networkOf = (subnet?: string) => subnet?.split('/subnets/')[0] || undefined;

export function describe(subscriptions: Row[], resources: Row[]): CloudItem[] {
	const cards = new Map<string, Row>();
	for (const card of resources)
		if (card.type === CARD && card.machine && !cards.has(card.machine)) cards.set(card.machine, card);
	return [
		...subscriptions.map(
			({ id, name }): CloudItem => ({ ref: id, what: 'account', name, kind: 'Azure subscription' })
		),
		...resources.flatMap((row): CloudItem[] => {
			const known = TYPES[row.type];
			if (!known || (row.type === 'microsoft.sql/servers/databases' && row.name === 'master')) return [];
			const card = cards.get(row.id);
			const state = row.state?.toLowerCase().replace('powerstate/', '');
			return [
				{
					ref: row.id,
					what: known.what,
					// a database is only unique within its server
					name: row.type === 'microsoft.sql/servers/databases' ? `${row.id.split('/').at(-3)}/${row.name}` : row.name,
					on:
						known.what === 'network'
							? `/subscriptions/${row.subscriptionId.toLowerCase()}`
							: networkOf(card?.subnet ?? row.subnet),
					running:
						known.what !== 'instance' && !row.type.includes('flexibleservers')
							? undefined
							: state === 'running' || state === 'ready' || state === 'starting'
								? true
								: state && /^(stopped|stopping|deallocated|deallocating|disabled)$/.test(state)
									? false
									: undefined,
					kind: known.kind,
					region: row.location,
					size: row.size || undefined,
					address: card?.address || row.address || undefined,
					engine: row.version || undefined
				}
			];
		})
	];
}

export async function discover(ctx: JobContext) {
	const bearer = await token(ctx);
	const subscriptions = await query(ctx, bearer, SUBSCRIPTIONS);
	// without the role the answer is empty, not an error
	if (!subscriptions.length) throw new Error('No subscriptions are visible; give the app the role Reader on them');
	const resources = await query(ctx, bearer, RESOURCES);
	return syncCloud(ctx, 'azure', `azure:${text(ctx.settings, 'tenant-id')}`, describe(subscriptions, resources));
}
