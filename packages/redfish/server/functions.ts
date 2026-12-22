import {
	AtlasApiError,
	ExtensionError,
	type ExtensionRecord,
	type FunctionContext,
	type JobContext
} from '@atlas-cmdb/extension-sdk/server';
import type {
	AddResult,
	AssetMatch,
	AssetSystems,
	EndpointData,
	Reading,
	RedfishSystem,
	SystemData,
	SystemsView
} from '../ui/types.js';
import { hasRedfishEndpoint, normalizeRedfishEndpoint, RedfishDeviceError } from './endpoint.js';
import {
	allRecords,
	discoveryParams,
	endpointKey,
	endpointResources,
	entryReadings,
	isFinished,
	saveSystems,
	systemKey,
	systemPaths,
	type RedfishResource,
	type Target
} from './redfish.js';

/** What the handlers use of a call's context; jobs and provider calls have no user. */
export type Ctx = Pick<FunctionContext, 'organization' | 'settings' | 'api'> & { user?: FunctionContext['user'] };

/** Adding an endpoint waits this long for discovery; Atlas gives a UI call 15 s in all. */
const ADD_WAIT_SECONDS = 10;
const DISCOVERY_SECONDS = 300;

const endpoints = (ctx: Ctx) => ctx.api.records<EndpointData>('endpoints');
const systems = (ctx: Ctx) => ctx.api.records<SystemData>('systems');

const list = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [value])
		.flatMap((entry) => String(entry ?? '').split(','))
		.map((entry) => entry.trim())
		.filter(Boolean);

export function target(settings: Ctx['settings']): Target {
	const credential = typeof settings.credential === 'string' ? settings.credential.trim() : '';
	if (!credential) throw new ExtensionError(400, 'Choose the credential the agent logs in to the BMCs with.');
	return { credential, tags: list(settings['agent-tags']) };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Viewers' tokens carry no agent scopes: they get cached readings only. */
const mayRunJobs = (ctx: Ctx) => !ctx.user || ctx.user.permissions.includes('content:edit');

function endpointInput(input: unknown): string {
	try {
		return normalizeRedfishEndpoint(String((input as { endpoint?: unknown })?.endpoint ?? ''));
	} catch (error) {
		if (error instanceof RedfishDeviceError) throw new ExtensionError(error.status, error.message);
		throw error;
	}
}

async function findEndpoint(ctx: Ctx, endpoint: string) {
	const record = (await endpoints(ctx).list({ key: endpointKey(endpoint) })).data[0];
	if (!record) throw new ExtensionError(404, `${endpoint} is not configured.`);
	return record;
}

type Reconciled = { status: 'created' | 'updated' | 'unchanged'; asset_id: string; name: string }
	| { status: 'ambiguous' }
	| { status: 'deleted'; asset_id: string };

// Links written before automatic reconciliation was available were all chosen by an editor.
const manuallyLinked = (data: SystemData) => data.manual_link ?? !!data.asset_id;

async function reconcileSystems(ctx: Ctx, records: ExtensionRecord<SystemData>[], jobId: string) {
	const category = typeof ctx.settings['reconcile-category'] === 'string'
		? ctx.settings['reconcile-category'].trim()
		: '';
	if (!category) return null;

	const pending = records.filter(({ data }) => !manuallyLinked(data));
	const store = systems(ctx);
	let ambiguous = 0;
	let failure: string | null = null;
	for (let offset = 0; offset < pending.length; offset += 200) {
		const batch = pending.slice(offset, offset + 200);
		try {
			const { items } = await ctx.api.post<{ items: Reconciled[] }>('assets/reconcile', {
				source: { agent_job_id: jobId },
				items: batch.map(({ data }) => {
					const serial = typeof data.serial === 'string' ? data.serial.trim() : '';
					const name = typeof data.name === 'string' ? data.name.trim() : '';
					return {
						external_id: systemKey(data.endpoint, data.system_path),
						category,
						...(serial && serial.length <= 500 && { identifiers: { serial_number: serial } }),
						create_name: (name || `${data.endpoint}${data.system_path}`).slice(0, 500)
					};
				})
			});
			for (const [index, item] of items.entries()) {
				if (item.status === 'ambiguous') {
					ambiguous++;
					continue;
				}
				// removed in Atlas: nothing to link to
				if (item.status === 'deleted') continue;
				const record = await store.get(batch[index]!.id);
				if (!manuallyLinked(record.data) &&
					(record.data.asset_id !== item.asset_id || record.data.asset_name !== item.name))
					await store.replace(record.id, {
						...record.data,
						asset_id: item.asset_id,
						asset_name: item.name,
						manual_link: false
					});
			}
		} catch (error) {
			failure ??= `Asset reconciliation failed: ${message(error)}`;
		}
	}
	return [failure, ambiguous ? `${ambiguous} system(s) matched multiple assets` : null]
		.filter(Boolean).join('. ') || null;
}

async function syncSystems(ctx: Ctx, endpoint: string, jobId: string, resources: RedfishResource[]) {
	const saved = await saveSystems(systems(ctx), endpoint, resources);
	const error = await reconcileSystems(ctx, saved, jobId);
	return { saved, error };
}

/** Save the systems of a finished discovery, refusing an endpoint without any. */
async function finishDiscovery(ctx: Ctx, endpoint: string, jobId: string) {
	let synced;
	try {
		synced = await syncSystems(ctx, endpoint, jobId, await ctx.api.agents.results<RedfishResource>(jobId));
	} catch (error) {
		throw new ExtensionError(502, `Could not discover ${endpoint}: ${message(error)}`);
	}
	if (synced.saved.length === 0)
		throw new ExtensionError(502, `No Redfish systems were found at ${endpoint}.`);
	return { count: synced.saved.length, error: synced.error };
}

export async function listSystems(ctx: Ctx): Promise<SystemsView> {
	const [configured, found] = await Promise.all([allRecords(endpoints(ctx)), allRecords(systems(ctx))]);
	return {
		configured: typeof ctx.settings.credential === 'string' && ctx.settings.credential.trim() !== '',
		endpoints: configured.map((record) => ({
			...record.data,
			id: record.id,
			systems: found.filter((system) => system.data.endpoint === record.data.endpoint).length
		})),
		systems: found.map((record) => ({ ...record.data, id: record.id }))
	};
}

/**
 * Add an endpoint and discover it. Waits up to 10 s for the agent; when it takes longer the
 * endpoint is added with its job, and `discovery-status` finishes the discovery.
 */
export async function addEndpoint(input: unknown, ctx: Ctx): Promise<AddResult> {
	const endpoint = endpointInput(input);
	const configured = await allRecords(endpoints(ctx));
	if (hasRedfishEndpoint(configured.map((record) => record.data.endpoint), endpoint))
		throw new ExtensionError(409, `${endpoint} is already configured.`);
	const to = target(ctx.settings);
	let job;
	try {
		job = await ctx.api.agents.create('redfish.get', discoveryParams(endpoint), {
			tags: to.tags,
			credential: to.credential,
			timeoutSeconds: DISCOVERY_SECONDS,
			waitSeconds: ADD_WAIT_SECONDS
		});
	} catch (error) {
		if (error instanceof AtlasApiError) throw new ExtensionError(error.status, error.message);
		throw error;
	}
	const record = (job_id: string | null): EndpointData => ({
		endpoint,
		added_at: new Date().toISOString(),
		job_id,
		synced_at: job_id ? null : new Date().toISOString(),
		error: null
	});
	if (!isFinished(job)) {
		await endpoints(ctx).put(endpointKey(endpoint), record(job.id));
		return { endpoint, systems: 0, queued: true, job: job.id };
	}
	if (job.status !== 'succeeded')
		throw new ExtensionError(502, `Could not discover ${endpoint}: ${job.error ?? job.status}`);
	const { count, error } = await finishDiscovery(ctx, endpoint, job.id);
	await endpoints(ctx).put(endpointKey(endpoint), { ...record(null), error });
	return { endpoint, systems: count };
}

/** Follow up a queued discovery: still queued, done, or refused (and the endpoint removed). */
export async function discoveryStatus(input: unknown, ctx: Ctx): Promise<AddResult> {
	const endpoint = endpointInput(input);
	const record = await findEndpoint(ctx, endpoint);
	const counted = async () => (await allRecords(systems(ctx), { endpoint: record.data.endpoint })).length;
	if (!record.data.job_id) return { endpoint, systems: await counted() };
	const job = await ctx.api.agents.job(record.data.job_id);
	if (!isFinished(job)) return { endpoint, systems: 0, queued: true, job: job.id };
	try {
		if (job.status !== 'succeeded')
			throw new ExtensionError(502, `Could not discover ${endpoint}: ${job.error ?? job.status}`);
		const { count, error } = await finishDiscovery(ctx, record.data.endpoint, job.id);
		await endpoints(ctx).put(record.key!, {
			...record.data, job_id: null, synced_at: new Date().toISOString(), error
		});
		return { endpoint, systems: count };
	} catch (error) {
		await endpoints(ctx).delete(record.id);
		throw error;
	}
}

/** Remove an endpoint and the systems discovered behind it. */
export async function removeEndpoint(input: unknown, ctx: Ctx) {
	const endpoint = endpointInput(input);
	const record = await findEndpoint(ctx, endpoint);
	for (const system of await allRecords(systems(ctx), { endpoint: record.data.endpoint }))
		await systems(ctx).delete(system.id);
	await endpoints(ctx).delete(record.id);
	return { endpoint };
}

export async function searchAssets(input: unknown, ctx: Ctx): Promise<AssetMatch[]> {
	const q = String((input as { q?: unknown })?.q ?? '').trim();
	if (!q) return [];
	const page = await ctx.api.get<{ data: AssetMatch[] }>('assets', { q, limit: 10 });
	return page.data.map(({ id, name, description }) => ({ id, name, description }));
}

async function setLink(ctx: Ctx, systemId: unknown, asset: { id: string; name: string } | null) {
	if (typeof systemId !== 'string' || !systemId) throw new ExtensionError(400, 'Choose a system.');
	let record;
	try {
		record = await systems(ctx).get(systemId);
	} catch (error) {
		if (error instanceof AtlasApiError && error.status === 404) throw new ExtensionError(404, 'System not found.');
		throw error;
	}
	const data = {
		...record.data, asset_id: asset?.id ?? null, asset_name: asset?.name ?? null, manual_link: true
	};
	await systems(ctx).replace(record.id, data);
	return { ...data, id: record.id } satisfies RedfishSystem;
}

/** Link a system to an asset, so the asset shows its readings. */
export async function link(input: unknown, ctx: Ctx) {
	const { system_id, asset_id } = (input ?? {}) as { system_id?: unknown; asset_id?: unknown };
	if (typeof asset_id !== 'string' || !asset_id) throw new ExtensionError(400, 'Choose an asset.');
	let asset;
	try {
		asset = await ctx.api.get<{ id: string; name: string }>(`assets/${encodeURIComponent(asset_id)}`);
	} catch (error) {
		if (error instanceof AtlasApiError && error.status === 404) throw new ExtensionError(404, 'Asset not found.');
		throw error;
	}
	return setLink(ctx, system_id, { id: asset.id, name: asset.name });
}

export const unlink = (input: unknown, ctx: Ctx) =>
	setLink(ctx, (input as { system_id?: unknown })?.system_id, null);

/** Systems linked to an asset, with their live readings (one cached job per endpoint). */
export async function assetSystems(ctx: Ctx, assetId: string): Promise<AssetSystems> {
	if (!assetId) return { systems: [], readings: [] };
	const linked = (await allRecords(systems(ctx), { asset_id: assetId })).map((record) => ({
		...record.data,
		id: record.id
	}));
	if (linked.length === 0) return { systems: [], readings: [] };
	let to: Target;
	try {
		to = target(ctx.settings);
	} catch {
		const readings = linked.map(
			(system): Reading => ({ item_id: system.id, name: 'Status', value: 'no credential', status: 'unknown' })
		);
		return { systems: linked, readings };
	}
	const byEndpoint = new Map<string, RedfishSystem[]>();
	for (const system of linked) byEndpoint.set(system.endpoint, [...(byEndpoint.get(system.endpoint) ?? []), system]);
	const values = await Promise.all(
		[...byEndpoint].map(async ([endpoint, group]) => {
			const refs = group.map((system) => ({ id: system.id, data: system }));
			const entry = await endpointResources(
				ctx.api.agents,
				ctx.organization.id,
				endpoint,
				refs.flatMap((ref) => systemPaths(ref.data)),
				to,
				{ refresh: mayRunJobs(ctx) }
			);
			return entryReadings(entry, refs);
		})
	);
	return { systems: linked, readings: values.flat() };
}

/** `contributes.metrics`: core calls it without a user, with `{ asset: { id } }`. */
export async function metrics(input: unknown, ctx: Ctx): Promise<Reading[]> {
	const assetId = (input as { asset?: { id?: unknown } })?.asset?.id;
	return (await assetSystems(ctx, typeof assetId === 'string' ? assetId : '')).readings;
}

export const systemForAsset = (input: unknown, ctx: Ctx) =>
	assetSystems(ctx, String((input as { asset_id?: unknown })?.asset_id ?? ''));

/** Scheduled job: re-discover the systems of every endpoint, one after the other. */
export async function discover(ctx: Ctx & Pick<JobContext, 'log'>) {
	const configured = await allRecords(endpoints(ctx));
	const to = target(ctx.settings);
	let discovered = 0;
	let failed = 0;
	for (const record of configured) {
		const { endpoint } = record.data;
		ctx.log(`Querying ${endpoint} via an agent`);
		try {
			const { job, results } = await ctx.api.agents.run<RedfishResource>('redfish.get', discoveryParams(endpoint), {
				tags: to.tags,
				credential: to.credential,
				timeoutSeconds: DISCOVERY_SECONDS
			});
			const { saved, error } = await syncSystems(ctx, endpoint, job.id, results);
			for (const { data } of saved)
				ctx.log(`Found ${data.name ?? data.system_path} (${data.model ?? 'unknown model'})`);
			if (error) ctx.log(`${endpoint}: ${error}`);
			discovered += saved.length;
			await endpoints(ctx).put(record.key!, {
				...record.data,
				job_id: null,
				synced_at: new Date().toISOString(),
				error
			});
		} catch (error) {
			failed++;
			ctx.log(`${endpoint}: ${message(error)}`);
			await endpoints(ctx).put(record.key!, { ...record.data, error: message(error) });
		}
	}
	ctx.log(`Discovery complete, ${discovered} system(s) saved`);
	if (configured.length && failed === configured.length) throw new Error('No endpoint could be queried.');
	return { discovered, failed };
}
