import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AtlasApiError } from '@atlas-cmdb/extension-sdk/server';
import { metrics, systemForAsset } from '../server/functions.js';
import { clearReadingsCache, systemKey } from '../server/redfish.js';
import { fakeCtx, job, systems } from './fake.js';

const fetched = [
	systems[1]!,
	{ path: '/redfish/v1/Chassis/1/Power', status: 200, body: { PowerControl: [{ PowerConsumedWatts: 312 }] } },
	{
		path: '/redfish/v1/Chassis/1/Thermal',
		status: 200,
		body: { Temperatures: [{ Name: 'CPU1', ReadingCelsius: 61, UpperThresholdCritical: 90 }] }
	}
];
const expected = [
	['Power state', 'On'],
	['Health', 'OK'],
	['Power draw', 312],
	['Temperature (CPU1)', 61]
];
const input = { asset: { id: 'asset-1' } };

/** A context with one system on `endpoint` linked to asset-1. */
async function linked(endpoint = 'bmc-9', ...args: Parameters<typeof fakeCtx>) {
	const fake = fakeCtx(...args);
	await fake.store.records('systems').put(systemKey(endpoint, '/redfish/v1/Systems/1'), {
		endpoint,
		system_path: '/redfish/v1/Systems/1',
		chassis_path: '/redfish/v1/Chassis/1',
		name: 'web-1',
		asset_id: 'asset-1',
		asset_name: 'Web server 1'
	});
	return { ...fake, id: fake.store.rows('systems')[0]!.id };
}

const names = (values: { name: string; value: unknown }[]) => values.map((value) => [value.name, value.value]);

beforeEach(() => {
	clearReadingsCache();
	vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('Redfish metrics', () => {
	it('serves metrics from one cached ephemeral job per endpoint', async () => {
		const { ctx, agents } = await linked('bmc-9', { credential: 'bmc', 'agent-tags': ['dc1'] }, { permissions: null });
		agents.create.mockResolvedValue(job('metrics-job', 'succeeded'));
		agents.results.mockResolvedValue(fetched);
		const [first, second] = await Promise.all([metrics(input, ctx), metrics(input, ctx)]);
		const third = await metrics(input, ctx);
		expect(agents.create).toHaveBeenCalledTimes(1);
		expect(agents.create.mock.calls[0]).toEqual([
			'redfish.get',
			{ endpoint: 'bmc-9', paths: ['/redfish/v1/Systems/1', '/redfish/v1/Chassis/1/Power', '/redfish/v1/Chassis/1/Thermal'] },
			expect.objectContaining({ credential: 'bmc', tags: ['dc1'], ephemeral: true })
		]);
		expect(agents.create.mock.calls[0]![2].waitSeconds).toBeLessThanOrEqual(8);
		for (const values of [first, second, third]) expect(names(values)).toEqual(expected);
	});

	it('refreshes after 30 seconds, and keeps organisations apart', async () => {
		const { ctx, agents } = await linked();
		agents.create.mockResolvedValue(job('j', 'succeeded'));
		agents.results.mockResolvedValue(fetched);
		await metrics(input, ctx);
		vi.setSystemTime(Date.now() + 29_000);
		await metrics(input, ctx);
		expect(agents.create).toHaveBeenCalledTimes(1);
		vi.setSystemTime(Date.now() + 2_000);
		await metrics(input, ctx);
		expect(agents.create).toHaveBeenCalledTimes(2);

		const other = await linked('bmc-9', { credential: 'bmc' }, { organization: 'org-2' });
		other.agents.create.mockResolvedValue(job('k', 'succeeded'));
		other.agents.results.mockResolvedValue(fetched);
		expect(names(await metrics(input, other.ctx))).toEqual(expected);
		expect(other.agents.create).toHaveBeenCalledTimes(1);
	});

	it('follows up a readings job that did not finish within the call', async () => {
		const { ctx, agents, id } = await linked();
		agents.create.mockResolvedValue(job('slow', 'running'));
		expect(await metrics(input, ctx)).toEqual([{ item_id: id, name: 'Status', value: 'waiting', status: 'unknown' }]);
		agents.job.mockResolvedValue(job('slow', 'succeeded'));
		agents.results.mockResolvedValue(fetched);
		expect(names(await metrics(input, ctx))).toEqual(expected);
		expect(agents.create).toHaveBeenCalledTimes(1);
		expect(agents.job).toHaveBeenCalledWith('slow');
	});

	it('reports systems without an agent or an answer as unknown', async () => {
		const noAgent = await linked('bmc-10');
		noAgent.agents.create.mockRejectedValue(
			new AtlasApiError(409, 'agent_unavailable', 'No online agent with tags dc1 can run redfish.get')
		);
		expect(await metrics(input, noAgent.ctx)).toEqual([
			{ item_id: noAgent.id, name: 'Status', value: 'no agent', status: 'unknown' }
		]);

		const refused = await linked('bmc-11');
		refused.agents.create.mockResolvedValue(job('f', 'failed', 'dial tcp: connection refused'));
		expect(await metrics(input, refused.ctx)).toEqual([
			{ item_id: refused.id, name: 'Status', value: 'unreachable', status: 'unknown' }
		]);
		// the failure is cached too: the BMC is not asked again within 30 s
		await metrics(input, refused.ctx);
		expect(refused.agents.create).toHaveBeenCalledTimes(1);
	});

	it('gives viewers cached readings only', async () => {
		const viewer = await linked('bmc-12', { credential: 'bmc' }, { permissions: ['organization:view'] });
		expect((await systemForAsset({ asset_id: 'asset-1' }, viewer.ctx)).readings).toEqual([
			{ item_id: viewer.id, name: 'Status', value: 'waiting', status: 'unknown' }
		]);
		expect(viewer.agents.create).not.toHaveBeenCalled();

		// core's provider call (no user) fills the cache for the same organisation and endpoint
		const provider = await linked('bmc-12', { credential: 'bmc' }, { permissions: null });
		provider.agents.create.mockResolvedValue(job('p', 'succeeded'));
		provider.agents.results.mockResolvedValue(fetched);
		await metrics(input, provider.ctx);
		const view = await systemForAsset({ asset_id: 'asset-1' }, viewer.ctx);
		expect(view.systems.map((system) => system.name)).toEqual(['web-1']);
		expect(names(view.readings)).toEqual(expected);
	});

	it('answers without a job for unlinked assets and a missing credential', async () => {
		const { ctx, agents, id } = await linked('bmc-13', {});
		expect(await metrics({ asset: { id: 'asset-2' } }, ctx)).toEqual([]);
		expect(await metrics(input, ctx)).toEqual([
			{ item_id: id, name: 'Status', value: 'no credential', status: 'unknown' }
		]);
		expect(agents.create).not.toHaveBeenCalled();
	});
});
