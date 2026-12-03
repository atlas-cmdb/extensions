import {
	AtlasApiError,
	ExtensionError,
	type AtlasClient,
	type ExtensionRecord
} from '@atlas-cmdb/extension-sdk/server';
import type { PingRow, ScanResults, ScanSummary } from '../ui/types.js';
import {
	agentTimeoutSeconds,
	compareIps,
	hostCount,
	ipKey,
	pingStat,
	scanSettings,
	type PingRecord,
	type PingResult
} from './ping.js';

/** The page and widget read at most this many addresses (pages of 100), and match against at most this many assets. */
export const MAX_ROWS = 2000;
export const MAX_ASSETS = 2000;

type Page<T> = { data: T[]; next_cursor: string | null };
type Asset = { id: string; name: string; data: Record<string, unknown> | null };
type Records = Pick<AtlasClient, 'records'>;

/** What the job needs of its context (a JobContext fits); narrow so tests can fake it. */
export type ScanContext = {
	settings: Record<string, unknown>;
	api: Pick<AtlasClient, 'agents' | 'records'>;
	log: (message: string) => void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function readPings(api: Records, max = Infinity) {
	const store = api.records<PingRecord>('pings');
	const records: ExtensionRecord<PingRecord>[] = [];
	let cursor: string | undefined;
	do {
		const page = await store.list({ limit: 100, cursor });
		records.push(...page.data);
		cursor = page.next_cursor ?? undefined;
	} while (cursor && records.length < max);
	return { records: records.slice(0, max), truncated: !!cursor || records.length > max };
}

/**
 * The `scan` job: one net.ping agent job per subnet, results stored per address as they come
 * in. A subnet that fails (no agent, outside its policy, timeout) is logged and skipped; the run
 * fails only when no subnet could be scanned.
 */
export async function scan(ctx: ScanContext) {
	let settings;
	try {
		settings = scanSettings(ctx.settings);
	} catch (error) {
		throw new ExtensionError(400, `Settings: ${message(error)}`);
	}
	const { subnets, tags, count, timeout } = settings;
	const store = ctx.api.records<PingRecord>('pings');
	// keep when offline addresses last answered
	const lastSeen = new Map(
		(await readPings(ctx.api)).records.map((record) => [record.key, record.data.last_seen ?? null])
	);
	let failed = 0;
	let saved = 0;
	for (const subnet of subnets) {
		try {
			const { job, results } = await ctx.api.agents.run<PingResult>(
				'net.ping',
				{ targets: [subnet], count, timeout_ms: timeout },
				{ tags, timeoutSeconds: agentTimeoutSeconds(subnet, count, timeout) }
			);
			const now = new Date().toISOString();
			// in batches of 500 (one request each), not one request per address: a /24 has 254
			// addresses and the API allows 30 writes a minute
			await store.putMany(
				results.map((result) => ({
					key: result.ip,
					data: {
						...pingStat(result),
						last_seen: result.online ? now : (lastSeen.get(result.ip) ?? null)
					}
				}))
			);
			saved += results.length;
			const online = results.filter((result) => result.online).length;
			ctx.log(
				`${subnet}: ${online} of ${results.length} online (${hostCount(subnet)} address(es), job ${job.id})`
			);
		} catch (error) {
			failed++;
			ctx.log(`${subnet}: ${message(error)}`);
		}
	}
	if (failed === subnets.length) throw new ExtensionError(502, 'No subnet could be scanned.');
	return { subnets: subnets.length, failed, saved };
}

/**
 * Assets by the addresses in their name or top-level data values (`ip: 10.0.0.5`,
 * `addresses: [...]`). The asset API filters only on name and description text, so this reads
 * the organisation's assets once per call, up to MAX_ASSETS.
 */
export async function assetsByIp(api: Pick<AtlasClient, 'get'>, max = MAX_ASSETS) {
	const byIp = new Map<string, { id: string; name: string }>();
	let cursor: string | null = null;
	let read = 0;
	do {
		const page: Page<Asset> = await api.get<Page<Asset>>('assets', { limit: 100, cursor });
		for (const asset of page.data)
			for (const value of [asset.name, ...Object.values(asset.data ?? {}).flat()]) {
				const key = typeof value === 'string' ? ipKey(value) : null;
				if (key && !byIp.has(key)) byIp.set(key, { id: asset.id, name: asset.name });
			}
		read += page.data.length;
		cursor = read < max ? page.next_cursor : null;
	} while (cursor);
	return byIp;
}

function summarise(records: ExtensionRecord<PingRecord>[], truncated: boolean): ScanSummary {
	return {
		total: records.length,
		online: records.filter((record) => record.data.online).length,
		last_scan: records.reduce<string | null>(
			(latest, record) => (!latest || record.updated_at > latest ? record.updated_at : latest),
			null
		),
		truncated
	};
}

/** Stored pings for the page, sorted by address, with the matching asset unless `assets: false`. */
export async function results(
	api: Pick<AtlasClient, 'get' | 'records'>,
	input: { assets?: boolean } | null = {}
): Promise<ScanResults> {
	const { records, truncated } = await readPings(api, MAX_ROWS);
	let byIp = new Map<string, { id: string; name: string }>();
	if (input?.assets !== false && records.length)
		try {
			byIp = await assetsByIp(api);
		} catch (error) {
			// without asset:read the scan results are still worth showing
			if (!(error instanceof AtlasApiError) || error.status !== 403) throw error;
		}
	const rows = records
		.map(
			({ data, updated_at }): PingRow => ({
				ip: data.ip,
				online: data.online,
				error: data.error ?? null,
				latency_ms: data.stats?.avgLatency ?? null,
				packet_loss: data.stats?.packetLoss ?? null,
				last_seen: data.last_seen ?? null,
				scanned_at: updated_at,
				asset: byIp.get(ipKey(data.ip) ?? '') ?? null
			})
		)
		.sort((a, b) => compareIps(a.ip, b.ip));
	return { ...summarise(records, truncated), rows };
}

/** Online and total addresses and the last scan, for the dashboard widget. */
export async function summary(api: Records): Promise<ScanSummary> {
	const { records, truncated } = await readPings(api, MAX_ROWS);
	return summarise(records, truncated);
}
