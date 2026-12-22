import { gunzipSync, gzipSync } from 'node:zlib';
import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import { each, list, message, sync, targets, text } from '@atlas-cmdb/discovery';
import { agentWalk, read, type Reading } from './snmp.js';
import { topology } from './topology.js';

type Stored = { reading: string; at: string };
const pack = (reading: Reading) => gzipSync(JSON.stringify(reading)).toString('base64');
const unpack = (stored: string) => JSON.parse(gunzipSync(Buffer.from(stored, 'base64')).toString()) as Reading;
const keyOf = (address: string) => address.replace(/[^\w.:-]/g, '_').slice(0, 200);

export async function discover(ctx: JobContext) {
	const { settings, api, log } = ctx;
	const tags = list(settings, 'agent-tags');
	const categories = {
		switches: text(settings, 'switch-category'),
		neighbours: text(settings, 'neighbour-category'),
		ports: text(settings, 'port-category')
	};
	const devices = targets(settings, 'switches', 'credential').map(({ address, credential }) => ({
		address: address.replace(/^https?:\/\//, ''),
		credential
	}));
	const readings = api.records<Stored>('readings');
	let failed = 0;
	const found = await each(devices, 4, async ({ address, credential }): Promise<Reading | null> => {
		try {
			const reading = await read(address, agentWalk(api, address, { credential, tags }), !!categories.ports);
			await readings.put(keyOf(address), { reading: pack(reading), at: new Date().toISOString() });
			return reading;
		} catch (error) {
			failed++;
			const [last] = (await readings.list({ key: keyOf(address) })).data;
			log(`${address}: ${message(error)}${last ? `; using what it said on ${last.data.at.slice(0, 10)}` : ''}`);
			return last ? unpack(last.data.reading) : null;
		}
	});
	if (failed === devices.length) throw new Error('No device answered');
	const { items, links } = topology(found.filter((reading) => reading !== null), categories);
	const result = await sync(ctx, 'network', 'snmp', { items, links });
	return { devices: devices.length, failed, assets: result.assets.size, linked: result.linked };
}
