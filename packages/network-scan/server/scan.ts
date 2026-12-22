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
type AssetLink = { id: string; name: string };
type Reconciled = { status: 'created' | 'updated' | 'unchanged'; asset_id: string }
	| { status: 'ambiguous' }
	| { status: 'deleted'; asset_id: string };

/** What the job needs of its context (a JobContext fits); narrow so tests can fake it. */
export type ScanContext = {
	settings: Record<string, unknown>;
	api: Pick<AtlasClient, 'agents' | 'records' | 'post'>;
	log: (message: string) => void;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const textSetting = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

async function reconcilePings(ctx: ScanContext, results: PingResult[], category: string, site: string, jobId: string) {
	const items = results.flatMap(({ ip, online }) => {
		const key = online && ipKey(ip);
		return key ? [{
			ip,
			observation: {
				external_id: JSON.stringify([site, key]),
				category,
				identifiers: { network_site: site, ip_address: ip },
				create_name: ip
			}
		}] : [];
	});
	const matches = new Map<string, string | null>();
	for (let offset = 0; offset < items.length; offset += 200) {
		const batch = items.slice(offset, offset + 200);
		try {
			const { items: reconciled } = await ctx.api.post<{ items: Reconciled[] }>(
				'assets/reconcile',
				{ items: batch.map(({ observation }) => observation), source: { agent_job_id: jobId } }
			);
			for (const [index, result] of reconciled.entries()) {
				const ip = batch[index]!.ip;
				if (result.status === 'ambiguous') {
					ctx.log(`${ip}: asset reconciliation found multiple matches`);
					matches.set(ip, null);
				} else if (result.status === 'deleted') {
					ctx.log(`${ip}: its asset was removed in Atlas`);
					matches.set(ip, null);
				} else matches.set(ip, result.asset_id);
			}
		} catch (error) {
			ctx.log(`Asset reconciliation failed: ${message(error)}`);
		}
	}
	return matches;
}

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
	const selectedCategory = textSetting(ctx.settings['reconcile-category']);
	const site = textSetting(ctx.settings['reconcile-site']).toLowerCase();
	const category = site && site.length <= 100 ? selectedCategory : '';
	if (selectedCategory && !category)
		ctx.log('Asset reconciliation needs a network site of up to 100 characters.');
	const store = ctx.api.records<PingRecord>('pings');
	// Keep the last response and confirmed asset when the same site's address goes offline.
	const last = new Map((await readPings(ctx.api)).records.map((record) => [record.key, record.data]));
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
			const matches = category ? await reconcilePings(ctx, results, category, site, job.id) : null;
			// in batches of 500 (one request each), not one request per address: a /24 has 254
			// addresses and the API allows 30 writes a minute
			const records = results.map((result) => {
				const previous = last.get(result.ip);
				const sameSite = previous?.reconcile_site === (matches ? site : undefined);
				const data: PingRecord = {
					...pingStat(result),
					last_seen: result.online ? now : ((sameSite && previous?.last_seen) || null),
					...(matches && {
						reconcile_site: site,
						asset_id: matches.has(result.ip)
							? matches.get(result.ip)!
							: ((sameSite && previous?.asset_id) || null)
					})
				};
				return { key: result.ip, data };
			});
			await store.putMany(records);
			for (const { key, data } of records) last.set(key, data);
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
async function assetLinks(api: Pick<AtlasClient, 'get'>, max = MAX_ASSETS) {
	const byIp = new Map<string, AssetLink>();
	const byId = new Map<string, AssetLink>();
	let cursor: string | null = null;
	let read = 0;
	do {
		const page: Page<Asset> = await api.get<Page<Asset>>('assets', { limit: 100, cursor });
		for (const asset of page.data) {
			const link = { id: asset.id, name: asset.name };
			byId.set(asset.id, link);
			for (const value of [asset.name, ...Object.values(asset.data ?? {}).flat()]) {
				const key = typeof value === 'string' ? ipKey(value) : null;
				if (key && !byIp.has(key)) byIp.set(key, link);
			}
		}
		read += page.data.length;
		cursor = read < max ? page.next_cursor : null;
	} while (cursor);
	return { byId, byIp };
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
	let links: Awaited<ReturnType<typeof assetLinks>> | undefined;
	if (input?.assets !== false && records.length)
		try {
			links = await assetLinks(api);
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
				asset: (data.reconcile_site
					? links?.byId.get(data.asset_id ?? '')
					: links?.byIp.get(ipKey(data.ip) ?? '')) ?? null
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
