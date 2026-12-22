import { describe, expect, it } from 'vitest';
import { AtlasApiError, ExtensionError } from '@atlas-cmdb/extension-sdk/server';
import {
	addEndpoint,
	discover,
	discoveryStatus,
	link,
	listSystems,
	removeEndpoint,
	searchAssets,
	unlink
} from '../server/functions.js';
import { fakeCtx, job, systems } from './fake.js';

const endpointsOf = (fake: ReturnType<typeof fakeCtx>) =>
	fake.store.rows('endpoints').map((record) => record.data.endpoint);

describe('Redfish endpoints', () => {
	it('adds an endpoint after discovery through the configured credential', async () => {
		const fake = fakeCtx({ credential: 'local:bmc', 'agent-tags': [] });
		fake.agents.create.mockResolvedValue(job('job-1', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		await expect(addEndpoint({ endpoint: 'bmc-1' }, fake.ctx)).resolves.toEqual({ endpoint: 'bmc-1', systems: 1 });
		expect(fake.agents.create.mock.calls[0]).toEqual([
			'redfish.get',
			{ endpoint: 'bmc-1', paths: ['/redfish/v1/Systems'], expand_members: true },
			expect.objectContaining({ credential: 'local:bmc', tags: [], timeoutSeconds: 300 })
		]);
		expect(fake.agents.create.mock.calls[0]![2].waitSeconds).toBeLessThanOrEqual(25);
		expect(endpointsOf(fake)).toEqual(['bmc-1']);
		expect(fake.store.rows('systems')[0]!.data).toMatchObject({ endpoint: 'bmc-1', name: 'web-1' });
	});

	it('refuses a duplicate endpoint with 409', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-1', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		await addEndpoint({ endpoint: 'https://BMC-1:8443' }, fake.ctx);
		const duplicate = addEndpoint({ endpoint: 'bmc-1:8443' }, fake.ctx);
		await expect(duplicate).rejects.toBeInstanceOf(ExtensionError);
		await expect(addEndpoint({ endpoint: 'BMC-1:8443' }, fake.ctx)).rejects.toMatchObject({ status: 409 });
		expect(fake.agents.create).toHaveBeenCalledTimes(1);
	});

	it('refuses bad input and a missing credential with 400', async () => {
		await expect(addEndpoint({ endpoint: 'http://bmc-1' }, fakeCtx().ctx)).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('HTTPS')
		});
		await expect(addEndpoint({ endpoint: 'bmc-1' }, fakeCtx({}).ctx)).rejects.toMatchObject({
			status: 400,
			message: expect.stringContaining('credential')
		});
	});

	it('passes on that no agent can run the job', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockRejectedValue(new AtlasApiError(409, 'agent_unavailable', 'No online agent can run redfish.get'));
		await expect(addEndpoint({ endpoint: 'bmc-1' }, fake.ctx)).rejects.toMatchObject({
			status: 409,
			message: 'No online agent can run redfish.get'
		});
		expect(endpointsOf(fake)).toEqual([]);
	});

	it('adds the endpoint and finishes discovery when the page polls, if the agent is slow', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-2', 'running'));
		await expect(addEndpoint({ endpoint: 'bmc-2' }, fake.ctx)).resolves.toEqual({
			endpoint: 'bmc-2',
			systems: 0,
			queued: true,
			job: 'job-2'
		});
		expect(endpointsOf(fake)).toEqual(['bmc-2']);
		expect((await listSystems(fake.ctx)).endpoints[0]).toMatchObject({ endpoint: 'bmc-2', job_id: 'job-2', systems: 0 });

		fake.agents.job.mockResolvedValueOnce(job('job-2', 'running'));
		await expect(discoveryStatus({ endpoint: 'bmc-2' }, fake.ctx)).resolves.toMatchObject({ queued: true });
		fake.agents.job.mockResolvedValueOnce(job('job-2', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		await expect(discoveryStatus({ endpoint: 'bmc-2' }, fake.ctx)).resolves.toEqual({ endpoint: 'bmc-2', systems: 1 });
		expect(fake.store.rows('systems')).toHaveLength(1);
		expect(fake.store.rows('endpoints')[0]!.data).toMatchObject({ job_id: null });
		// done: asking again only counts
		await expect(discoveryStatus({ endpoint: 'bmc-2' }, fake.ctx)).resolves.toEqual({ endpoint: 'bmc-2', systems: 1 });
		expect(fake.agents.job).toHaveBeenCalledTimes(2);
	});

	it('refuses an endpoint the agent could not discover', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-3', 'failed', 'dial tcp: connection refused'));
		await expect(addEndpoint({ endpoint: 'bmc-3' }, fake.ctx)).rejects.toMatchObject({
			status: 502,
			message: expect.stringContaining('connection refused')
		});
		fake.agents.create.mockResolvedValue(job('job-4', 'succeeded'));
		fake.agents.results.mockResolvedValue([systems[0]]);
		await expect(addEndpoint({ endpoint: 'bmc-4' }, fake.ctx)).rejects.toMatchObject({
			status: 502,
			message: 'No Redfish systems were found at bmc-4.'
		});
		expect(endpointsOf(fake)).toEqual([]);
	});

	it('removes a queued endpoint whose discovery failed', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-5', 'queued'));
		await addEndpoint({ endpoint: 'bmc-5' }, fake.ctx);
		fake.agents.job.mockResolvedValue(job('job-5', 'expired'));
		await expect(discoveryStatus({ endpoint: 'bmc-5' }, fake.ctx)).rejects.toMatchObject({
			status: 502,
			message: expect.stringContaining('expired')
		});
		expect(endpointsOf(fake)).toEqual([]);
	});

	it('removes an endpoint with its systems', async () => {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-6', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		await addEndpoint({ endpoint: 'bmc-6' }, fake.ctx);
		await expect(removeEndpoint({ endpoint: 'BMC-6' }, fake.ctx)).resolves.toEqual({ endpoint: 'bmc-6' });
		expect(fake.store.rows('endpoints')).toEqual([]);
		expect(fake.store.rows('systems')).toEqual([]);
		await expect(removeEndpoint({ endpoint: 'bmc-6' }, fake.ctx)).rejects.toMatchObject({ status: 404 });
	});
});

describe('Redfish asset links', () => {
	async function discovered() {
		const fake = fakeCtx();
		fake.agents.create.mockResolvedValue(job('job-1', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		await addEndpoint({ endpoint: 'bmc-1' }, fake.ctx);
		return { ...fake, id: fake.store.rows('systems')[0]!.id };
	}

	it('searches assets through the Atlas API', async () => {
		const fake = fakeCtx();
		expect(await searchAssets({ q: 'web' }, fake.ctx)).toEqual([{ id: 'asset-1', name: 'Web server 1', description: null }]);
		expect(fake.get).toHaveBeenCalledWith('assets', { q: 'web', limit: 10 });
		expect(await searchAssets({ q: ' ' }, fake.ctx)).toEqual([]);
	});

	it('links and unlinks a system', async () => {
		const fake = await discovered();
		await expect(link({ system_id: fake.id, asset_id: 'asset-1' }, fake.ctx)).resolves.toMatchObject({
			id: fake.id,
			asset_id: 'asset-1',
			asset_name: 'Web server 1'
		});
		expect((await listSystems(fake.ctx)).systems[0]).toMatchObject({ asset_id: 'asset-1' });
		await expect(unlink({ system_id: fake.id }, fake.ctx)).resolves.toMatchObject({ asset_id: null, asset_name: null });
	});

	it('refuses unknown assets and systems', async () => {
		const fake = await discovered();
		await expect(link({ system_id: fake.id, asset_id: 'nope' }, fake.ctx)).rejects.toMatchObject({ status: 404 });
		await expect(link({ system_id: 'nope', asset_id: 'asset-1' }, fake.ctx)).rejects.toMatchObject({ status: 404 });
		await expect(unlink({}, fake.ctx)).rejects.toMatchObject({ status: 400 });
	});
});

describe('Redfish discovery job', () => {
	it('reconciles systems at a stable source key and leaves manually selected links alone', async () => {
		const fake = fakeCtx({ credential: 'bmc', 'reconcile-category': 'hardware' });
		fake.agents.create.mockResolvedValue(job('initial', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		fake.agents.run.mockResolvedValue({ job: job('repeat', 'succeeded'), results: systems });
		fake.post.mockResolvedValue({
			items: [{ status: 'unchanged', asset_id: 'asset-auto', name: 'Existing CMDB server' }]
		});

		await addEndpoint({ endpoint: 'bmc-1' }, fake.ctx);
		await discover(fake.ctx);
		expect(fake.post.mock.calls[0]?.[1].items).toEqual(fake.post.mock.calls[1]?.[1].items);
		expect(fake.post.mock.calls[1]?.[1]).toMatchObject({ source: { agent_job_id: 'repeat' } });
		expect(fake.post).toHaveBeenCalledWith('assets/reconcile', {
			source: { agent_job_id: 'initial' },
			items: [{
				external_id: expect.any(String),
				category: 'hardware',
				identifiers: { serial_number: 'S1' },
				create_name: 'web-1'
			}]
		});
		const system = fake.store.rows('systems')[0]!;
		expect(system.data).toMatchObject({ asset_id: 'asset-auto', asset_name: 'Existing CMDB server' });
		await link({ system_id: system.id, asset_id: 'asset-1' }, fake.ctx);
		await discover(fake.ctx);
		expect(fake.store.rows('systems')[0]!.data.asset_id).toBe('asset-1');
		await unlink({ system_id: system.id }, fake.ctx);
		await discover(fake.ctx);
		expect(fake.store.rows('systems')[0]!.data.asset_id).toBeNull();
		expect(fake.post).toHaveBeenCalledTimes(2);
	});

	it('keeps discovered systems when asset reconciliation is unavailable', async () => {
		const fake = fakeCtx({ credential: 'bmc', 'reconcile-category': 'hardware' });
		fake.agents.create.mockResolvedValue(job('initial', 'succeeded'));
		fake.agents.results.mockResolvedValue(systems);
		fake.post.mockRejectedValue(new Error('Grant assets:reconcile'));
		await expect(addEndpoint({ endpoint: 'bmc-1' }, fake.ctx)).resolves.toMatchObject({ systems: 1 });
		expect(fake.store.rows('endpoints')[0]!.data.error).toBe(
			'Asset reconciliation failed: Grant assets:reconcile'
		);
		expect(fake.store.rows('systems')[0]!.data.asset_id).toBeNull();
	});

	it('re-discovers every endpoint and logs what it found', async () => {
		const fake = fakeCtx();
		await fake.store.records('endpoints').put('a', { endpoint: 'bmc-1', job_id: 'old', error: null });
		await fake.store.records('endpoints').put('b', { endpoint: 'bmc-2', job_id: null, error: null });
		fake.agents.run
			.mockResolvedValueOnce({ job: job('r1', 'succeeded'), results: systems })
			.mockRejectedValueOnce(new AtlasApiError(502, 'agent_job_failed', 'connection refused'));
		await expect(discover(fake.ctx)).resolves.toEqual({ discovered: 1, failed: 1 });
		expect(fake.agents.run.mock.calls[0]!.slice(0, 2)).toEqual([
			'redfish.get',
			{ endpoint: 'bmc-1', paths: ['/redfish/v1/Systems'], expand_members: true }
		]);
		expect(fake.log).toEqual([
			'Querying bmc-1 via an agent',
			'Found web-1 (R650)',
			'Querying bmc-2 via an agent',
			'bmc-2: connection refused',
			'Discovery complete, 1 system(s) saved'
		]);
		expect(fake.store.rows('endpoints').map((record) => record.data)).toMatchObject([
			{ endpoint: 'bmc-1', job_id: null, error: null },
			{ endpoint: 'bmc-2', error: 'connection refused' }
		]);
	});

	it('fails when no endpoint could be queried', async () => {
		const fake = fakeCtx();
		await fake.store.records('endpoints').put('a', { endpoint: 'bmc-1', job_id: null, error: null });
		fake.agents.run.mockRejectedValue(new Error('No online agent'));
		await expect(discover(fake.ctx)).rejects.toThrow('No endpoint could be queried.');
	});
});
