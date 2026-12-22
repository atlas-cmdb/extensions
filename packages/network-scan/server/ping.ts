import { isIP } from 'node:net';

/**
 * Pure logic of the scan (no SDK runtime): settings, address parsing, the agent timeout and
 * the stored shape. Ported from Atlas' former built-in Network Scan add-on.
 */

/** What the agent's net.ping action reports per address. */
export type PingResult = {
	ip: string;
	online: boolean;
	transmitted: number;
	received: number;
	packet_loss: number;
	min_ms?: number;
	avg_ms?: number;
	max_ms?: number;
	error?: string;
};

/** The `ping_stat` shape the add-on (and the in-process scanner before it) stored per address. */
export function pingStat(result: PingResult) {
	return {
		ip: result.ip,
		online: result.online,
		...(result.error ? { error: result.error } : {}),
		stats: {
			transmitted: result.transmitted,
			received: result.received,
			packetLoss: result.packet_loss,
			minLatency: result.min_ms,
			avgLatency: result.avg_ms,
			maxLatency: result.max_ms
		}
	};
}

/** A record of the `pings` collection, keyed by ip: the ping_stat plus when it last answered. */
export type PingRecord = ReturnType<typeof pingStat> & {
	last_seen: string | null;
	reconcile_site?: string;
	asset_id?: string | null;
};

// ---- addresses (parseCidr as in Atlas' agent action catalog, so both accept the same) ----

type Cidr = { version: 4 | 6; start: bigint; end: bigint; size: bigint };

function ipToBigint(ip: string): { version: 4 | 6; value: bigint } | null {
	const version = isIP(ip);
	if (version === 4)
		return {
			version,
			value: ip.split('.').reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n)
		};
	if (version !== 6) return null;
	const [head, tail] = ip.split('::') as [string, string | undefined];
	const parse = (part: string | undefined) => (part ? part.split(':') : []);
	let groups = parse(head);
	const rest = parse(tail);
	// embedded IPv4 (::ffff:1.2.3.4)
	const last = (tail === undefined ? groups : rest).at(-1);
	if (last?.includes('.')) {
		const v4 = ipToBigint(last)!.value;
		const replacement = [(v4 >> 16n).toString(16), (v4 & 0xffffn).toString(16)];
		if (tail === undefined) groups = [...groups.slice(0, -1), ...replacement];
		else rest.splice(-1, 1, ...replacement);
	}
	const fill = tail === undefined ? [] : Array(8 - groups.length - rest.length).fill('0');
	const all = [...groups, ...fill, ...rest];
	if (all.length !== 8) return null;
	return {
		version,
		value: all.reduce((acc, group) => (acc << 16n) | BigInt(parseInt(group || '0', 16)), 0n)
	};
}

export function parseCidr(value: string): Cidr | null {
	const [address, prefixText] = value.trim().split('/') as [string, string | undefined];
	const ip = ipToBigint(address);
	if (!ip) return null;
	const bits = ip.version === 4 ? 32 : 128;
	const prefix = prefixText === undefined ? bits : Number(prefixText);
	if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
	const hostBits = BigInt(bits - prefix);
	const start = (ip.value >> hostBits) << hostBits;
	const size = 1n << hostBits;
	return { version: ip.version, start, end: start + size - 1n, size };
}

/**
 * One key per address however it is written (`::1` and `0:0::1` match), for joining pings
 * with assets; an interface address such as `10.0.0.5/24` counts as 10.0.0.5. Null if no IP.
 */
export function ipKey(value: string): string | null {
	const ip = ipToBigint(value.trim().split('/')[0]!);
	return ip ? `${ip.version}:${ip.value.toString(16)}` : null;
}

/** Sort order of addresses: IPv4 before IPv6, numerically within each. */
export function compareIps(a: string, b: string): number {
	const x = ipToBigint(a);
	const y = ipToBigint(b);
	if (!x || !y) return x ? -1 : y ? 1 : a.localeCompare(b);
	if (x.version !== y.version) return x.version - y.version;
	return x.value < y.value ? -1 : x.value > y.value ? 1 : 0;
}

export const hostCount = (subnet: string) => Number(parseCidr(subnet)?.size ?? 1n);

/**
 * How long the agent may work on one subnet: it pings 64 hosts at a time, and slow networks
 * get a minute extra. At most an hour, the longest an agent job (and an extension job) may run.
 */
export function agentTimeoutSeconds(subnet: string, count: number, timeoutMs: number): number {
	const seconds = Math.ceil((hostCount(subnet) / 64 + 1) * count * (timeoutMs / 1000)) + 60;
	return Math.min(seconds, 3600);
}

// ---- settings ----------------------------------------------------------------------------

export type ScanSettings = { subnets: string[]; tags: string[]; count: number; timeout: number };

/** A list setting; also accepts a comma-separated string (settings saved by hand or migrated). */
export const list = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [value])
		.flatMap((entry) => String(entry ?? '').split(','))
		.map((entry) => entry.trim())
		.filter(Boolean);

const TAG = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** Agent tags the way Atlas stores them: lower case, unique, sorted (at most 20). */
export function normaliseTags(input: unknown): string[] {
	const tags = [...new Set(list(input).map((tag) => tag.toLowerCase()))];
	const invalid = tags.find((tag) => !TAG.test(tag));
	if (invalid) throw new Error(`Invalid tag "${invalid}": lowercase letters, digits, . _ -`);
	if (tags.length > 20) throw new Error('At most 20 agent tags.');
	return tags.sort();
}

const numberOr = (value: unknown, fallback: number) =>
	value === undefined || value === null || value === '' ? fallback : Number(value);

/**
 * Validate the organisation's settings; Atlas only checks their types, so this enforces the
 * rules the add-on's settings form had. Throws with a message for the run log.
 */
export function scanSettings(settings: Record<string, unknown>): ScanSettings {
	const subnets = list(settings.subnets);
	if (!subnets.length) throw new Error('Enter at least one subnet or IP address.');
	const invalid = subnets.find((subnet) => !parseCidr(subnet));
	if (invalid) throw new Error(`"${invalid}" is not an IP address or CIDR.`);
	const count = numberOr(settings.count, 3);
	const timeout = numberOr(settings.timeout, 1000);
	if (!Number.isInteger(count) || count < 1 || count > 10)
		throw new Error('Packets per host: 1 to 10.');
	if (!Number.isInteger(timeout) || timeout < 100 || timeout > 30_000)
		throw new Error('Timeout per packet: 100 to 30000 ms.');
	return { subnets, tags: normaliseTags(settings['agent-tags']), count, timeout };
}
