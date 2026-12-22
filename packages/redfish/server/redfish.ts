import { createHash } from 'node:crypto';
import type { AgentJob, AgentJobInput, ExtensionRecord } from '@atlas-cmdb/extension-sdk/server';
import type { Reading, SystemData } from '../ui/types.js';

/**
 * Redfish logic without the SDK runtime: discovery results into system records, readings from
 * fetched resources, and the shared readings cache. The API parts are passed in, so tests use
 * fakes.
 */

/** One fetched resource, as the agent's redfish.get action reports it. */
export type RedfishResource = { path: string; status?: number; body?: any; error?: string };

export type Page<T> = { data: ExtensionRecord<T>[]; next_cursor: string | null };
export type Records<T> = {
	list(query?: { where?: Record<string, string>; limit?: number; cursor?: string }): Promise<Page<T>>;
	put(key: string, data: T): Promise<ExtensionRecord<T>>;
};

type JobInput = AgentJobInput & { waitSeconds?: number };
export type Agents = {
	create(action: string, params: unknown, input?: JobInput): Promise<AgentJob>;
	job(id: string): Promise<AgentJob>;
	results<T = unknown>(id: string): Promise<T[]>;
	cancel(id: string): Promise<AgentJob>;
};

/** Where jobs run and with which BMC login (the extension's settings). */
export type Target = { tags: string[]; credential: string };

export const SYSTEMS = '/redfish/v1/Systems';
export const METRICS_TTL_MS = 30_000;
/** core gives a metrics call 10 s; an answer after that is picked up on the next poll */
const METRICS_WAIT_SECONDS = 6;
const METRICS_JOB_SECONDS = 30;
/** a readings job still unfinished after this is given up */
const METRICS_JOB_MAX_MS = 90_000;

const FINISHED = ['succeeded', 'failed', 'cancelled', 'expired'];
export const isFinished = (job: Pick<AgentJob, 'status'>) => FINISHED.includes(job.status);

/** Same ids as the former add-on's items, so links survive a re-discovery. */
export const systemKey = (endpoint: string, path: string) =>
	createHash('md5').update(`${endpoint}${path}`).digest('hex');

export const endpointKey = (endpoint: string) =>
	createHash('md5').update(endpoint.toLowerCase()).digest('hex');

export const discoveryParams = (endpoint: string) => ({
	endpoint,
	paths: [SYSTEMS],
	expand_members: true
});

/** Every record of a collection matching `where` (pages of 100). */
export async function allRecords<T>(records: Pick<Records<T>, 'list'>, where?: Record<string, string>) {
	const all: ExtensionRecord<T>[] = [];
	let cursor: string | undefined;
	do {
		const page = await records.list({ where, limit: 100, cursor });
		all.push(...page.data);
		cursor = page.next_cursor ?? undefined;
	} while (cursor);
	return all;
}

/** Save every system in a discovery result, keeping existing asset links. */
export async function saveSystems(records: Records<SystemData>, endpoint: string, resources: RedfishResource[]) {
	const collection = resources.find((resource) => resource.path === SYSTEMS);
	if (!collection?.body) {
		const reason = collection?.error ?? (collection?.status ? `HTTP ${collection.status}` : 'no answer');
		throw new Error(`${endpoint}${SYSTEMS}: ${reason}`);
	}
	const existing = new Map((await allRecords(records, { endpoint })).map((record) => [record.key, record.data]));
	const saved: ExtensionRecord<SystemData>[] = [];
	for (const resource of resources) {
		if (resource.path === SYSTEMS || !resource.body || (resource.status ?? 500) >= 400) continue;
		const system = resource.body;
		const key = systemKey(endpoint, resource.path);
		const previous = existing.get(key);
		saved.push(await records.put(key, {
			endpoint,
			system_path: resource.path,
			chassis_path: system.Links?.Chassis?.[0]?.['@odata.id'] ?? null,
			name: system.Name,
			model: system.Model,
			serial: system.SerialNumber,
			manufacturer: system.Manufacturer,
			power_state: system.PowerState,
			health: system.Status?.Health,
			synced_at: new Date().toISOString(),
			asset_id: previous?.asset_id ?? null,
			asset_name: previous?.asset_name ?? null,
			...(previous?.manual_link !== undefined && { manual_link: previous.manual_link })
		}));
	}
	return saved;
}

type SystemRef = { id: string; data: Pick<SystemData, 'system_path' | 'chassis_path'> };

/** The resources one system's readings need: the system, and its chassis' Power and Thermal. */
export const systemPaths = ({ system_path, chassis_path }: SystemRef['data']) =>
	[system_path, ...(chassis_path ? [`${chassis_path}/Power`, `${chassis_path}/Thermal`] : [])];

/** Readings for one system from its fetched resources (system, chassis Power and Thermal). */
export function readings(item: SystemRef, resources: Map<string, RedfishResource>): Reading[] {
	const { system_path, chassis_path } = item.data;
	const system = resources.get(system_path);
	if (!system?.body) return [{ item_id: item.id, name: 'Status', value: 'unreachable', status: 'unknown' }];
	const values: Reading[] = [
		{
			item_id: item.id,
			name: 'Power state',
			value: system.body.PowerState ?? 'Unknown',
			status: system.body.PowerState === 'On' ? 'ok' : 'warning'
		}
	];
	if (system.body.Status?.Health)
		values.push({
			item_id: item.id,
			name: 'Health',
			value: system.body.Status.Health,
			status: system.body.Status.Health === 'OK' ? 'ok' : 'critical'
		});
	if (!chassis_path) return values;
	// classic Power/Thermal resources; newer BMCs still expose them next to the subsystems
	const watts = resources.get(`${chassis_path}/Power`)?.body?.PowerControl?.[0]?.PowerConsumedWatts;
	if (watts != null) values.push({ item_id: item.id, name: 'Power draw', value: watts, unit: 'W', status: 'ok' });
	const temperatures = (resources.get(`${chassis_path}/Thermal`)?.body?.Temperatures ?? []).filter(
		(temperature: any) => temperature.ReadingCelsius != null
	);
	if (temperatures.length) {
		const hottest = temperatures.reduce((a: any, b: any) => (b.ReadingCelsius > a.ReadingCelsius ? b : a));
		const critical = hottest.UpperThresholdCritical;
		values.push({
			item_id: item.id,
			name: `Temperature (${hottest.Name ?? 'max'})`,
			value: hottest.ReadingCelsius,
			unit: '°C',
			status: critical != null && hottest.ReadingCelsius >= critical ? 'critical' : 'ok'
		});
	}
	return values;
}

/**
 * Live readings are fetched by one ephemeral redfish.get job per endpoint and served from a 30 s
 * cache, whoever is looking: viewers poll every few seconds, BMCs and agents should not notice.
 * One container serves every organisation, so entries are keyed by organisation and endpoint.
 */
export type CacheEntry = {
	at: number;
	paths: Set<string>;
	resources?: Map<string, RedfishResource>;
	error?: string;
	noAgent?: boolean;
	/** a job that did not finish within the call; followed up by the next one */
	job?: { id: string; since: number };
	pending?: Promise<void>;
};
const cache = new Map<string, CacheEntry>();

export function clearReadingsCache() {
	cache.clear();
}

async function refresh(agents: Agents, entry: CacheEntry, endpoint: string, to: Target) {
	try {
		let job: AgentJob;
		if (entry.job) job = await agents.job(entry.job.id);
		else {
			job = await agents.create(
				'redfish.get',
				{ endpoint, paths: [...entry.paths].slice(0, 50) },
				{
					tags: to.tags,
					credential: to.credential,
					timeoutSeconds: METRICS_JOB_SECONDS,
					waitSeconds: METRICS_WAIT_SECONDS,
					ephemeral: true
				}
			);
			entry.job = { id: job.id, since: Date.now() };
		}
		if (!isFinished(job)) {
			if (Date.now() - entry.job.since < METRICS_JOB_MAX_MS) return;
			await agents.cancel(job.id).catch(() => undefined);
			throw new Error('redfish.get did not finish in time');
		}
		entry.job = undefined;
		if (job.status !== 'succeeded') throw new Error(job.error ?? `redfish.get ${job.status}`);
		const results = await agents.results<RedfishResource>(job.id);
		entry.resources = new Map(results.map((resource) => [resource.path, resource]));
		entry.error = undefined;
		entry.noAgent = false;
	} catch (error) {
		entry.job = undefined;
		entry.resources = undefined;
		entry.error = error instanceof Error ? error.message : String(error);
		// Atlas refuses a job at once (409) when no online agent can run it
		entry.noAgent = (error as { status?: number }).status === 409 || entry.error.includes('agent');
	}
	entry.at = Date.now();
}

/**
 * The cached resources of an endpoint, refreshed when stale or missing a path. Concurrent
 * callers share one refresh; while it runs they get the previous answer if there is one.
 * `refresh: false` only reads the cache (callers that may not run agent jobs).
 */
export async function endpointResources(
	agents: Agents,
	organizationId: string,
	endpoint: string,
	paths: string[],
	to: Target,
	options: { refresh?: boolean } = {}
): Promise<CacheEntry> {
	const key = `${organizationId}|${endpoint}`;
	const entry = cache.get(key) ?? newEntry(key);
	const covered = paths.every((path) => entry.paths.has(path));
	if (covered && entry.at && Date.now() - entry.at < METRICS_TTL_MS) return entry;
	if (options.refresh === false) return entry;
	if (entry.pending) {
		if (!entry.resources && !entry.error) await entry.pending;
		return entry;
	}
	for (const path of paths) entry.paths.add(path);
	entry.pending = refresh(agents, entry, endpoint, to).finally(() => (entry.pending = undefined));
	await entry.pending;
	return entry;
}

function newEntry(key: string): CacheEntry {
	sweep();
	const entry: CacheEntry = { at: 0, paths: new Set() };
	cache.set(key, entry);
	return entry;
}

/** Forget endpoints nobody looked at for a while, so the shared container does not grow. */
function sweep() {
	if (cache.size < 1000) return;
	for (const [key, entry] of cache)
		if (!entry.pending && Date.now() - entry.at > 10 * 60_000) cache.delete(key);
}

/** Readings of systems from their endpoint's cache entry, or why there are none. */
export function entryReadings(entry: CacheEntry, systems: SystemRef[]): Reading[] {
	if (entry.resources) return systems.flatMap((system) => readings(system, entry.resources!));
	const value = entry.error ? (entry.noAgent ? 'no agent' : 'unreachable') : 'waiting';
	return systems.map((system) => ({ item_id: system.id, name: 'Status', value, status: 'unknown' as const }));
}
