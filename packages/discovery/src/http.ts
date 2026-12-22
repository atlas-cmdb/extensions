import { AtlasApiError, ExtensionError, type AtlasClient } from '@atlas-cmdb/extension-sdk/server';

/** One `http.request` result of an Atlas agent. */
type AgentAnswer = {
	status: number;
	headers?: Record<string, string>;
	body?: string;
	encoding?: 'base64';
	/** the agent relays at most 512 KB */
	truncated?: boolean;
};
export class TooLarge extends Error {}

export type JsonRequest = {
	method?: 'GET' | 'POST' | 'DELETE';
	headers?: Record<string, string>;
	body?: string;
	/** send the stored credential; off for calls that carry a session of their own */
	login?: boolean;
};

const hint = (status: number) =>
	status === 401 || status === 403 ? ' (check the credential and its rights)' : '';

/** JSON from a system in the customer's network, through an agent that holds the credential. */
export function agentJson(api: AtlasClient, options: { credential?: string; tags: string[] }) {
	return async <T>(url: string, request: JsonRequest = {}): Promise<T> => {
		const { results } = await api.agents.run<AgentAnswer>(
			'http.request',
			{
				method: request.method ?? 'GET',
				url,
				headers: { accept: 'application/json', ...request.headers },
				...(request.body !== undefined ? { body: request.body } : {}),
				timeout_ms: 60_000
			},
			{
				tags: options.tags,
				credential: request.login === false ? undefined : options.credential,
				timeoutSeconds: 90,
				// answers can hold a session: nothing of it stays in the job history
				ephemeral: true
			}
		);
		const answer = results[0];
		const where = new URL(url);
		const name = `${where.host}${where.pathname}`;
		if (!answer) throw new AtlasApiError(502, 'no_answer', `${name} gave no answer`);
		if (answer.status < 200 || answer.status > 299)
			throw new AtlasApiError(502, 'upstream', `${name} answered ${answer.status}${hint(answer.status)}`);
		if (answer.truncated) throw new TooLarge(`${name} answered more than an agent can relay`);
		const text = Buffer.from(answer.body ?? '', answer.encoding === 'base64' ? 'base64' : 'utf8').toString();
		try {
			return (text ? JSON.parse(text) : null) as T;
		} catch {
			throw new AtlasApiError(502, 'upstream', `${name} did not answer with JSON`);
		}
	};
}

/** Reads one answer of a cloud service that Atlas reaches directly. */
export async function answerOf(response: Response, name: string): Promise<string> {
	const text = await response.text();
	if (response.ok) return text;
	const reason = /"message"\s*:\s*"([^"]{1,200})|<Message>([^<]{1,200})/.exec(text);
	throw new Error(`${name} answered ${response.status}${reason ? `: ${reason[1] ?? reason[2]}` : hint(response.status)}`);
}

// ── settings ─────────────────────────────────────────────────────────────────

type Settings = Record<string, unknown>;
export const text = (settings: Settings, name: string): string | undefined => {
	const value = settings[name];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};
export const list = (settings: Settings, name: string): string[] => {
	const value = settings[name];
	return [
		...new Set(
			(Array.isArray(value) ? value : [value])
				.flatMap((entry) => String(entry ?? '').split(','))
				.map((entry) => entry.trim())
				.filter(Boolean)
		)
	];
};
/** Base addresses such as `https://pve.example:8006`, without a trailing slash. */
export const addresses = (settings: Settings, name: string): string[] =>
	list(settings, name).map((entry) => {
		try {
			const url = new URL(/^https?:\/\//i.test(entry) ? entry : `https://${entry}`);
			return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
		} catch {
			throw new ExtensionError(422, `${entry} is not an address`);
		}
	});

/**
 * Runs each source on its own, so one that can't be reached doesn't stop the others; fails when
 * none succeeded, so the run shows as failed.
 */
export async function eachSource<T>(
	sources: T[],
	name: (source: T) => string,
	log: (message: string) => void,
	run: (source: T) => Promise<unknown>
) {
	let failed = 0;
	for (const source of sources)
		try {
			await run(source);
		} catch (error) {
			failed++;
			log(`${name(source)}: ${error instanceof Error ? error.message : String(error)}`);
		}
	if (failed && failed === sources.length) throw new Error('No source could be read');
}

export type Target = { address: string; credential?: string };
/**
 * A list setting of addresses. An entry may name a credential of its own after a space, as in
 * `https://cluster-2:6443 k8s-cluster-2`; the others use the common one.
 */
export function targets(settings: Settings, name: string, credential: string): Target[] {
	const common = text(settings, credential);
	return list(settings, name).map((entry) => {
		const [address, own, ...rest] = entry.split(/\s+/);
		if (rest.length) throw new ExtensionError(422, `${entry}: enter an address and the name of one credential`);
		return { address: addresses({ value: address }, 'value')[0]!, credential: own ?? common };
	});
}

/** Runs `work` for every entry, a few at a time, and keeps the order. */
export async function each<T, R>(entries: T[], atOnce: number, work: (entry: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(entries.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(atOnce, entries.length) }, async () => {
			while (next < entries.length) {
				const index = next++;
				results[index] = await work(entries[index]!);
			}
		})
	);
	return results;
}

/** A MAC address as `aa:bb:cc:dd:ee:ff`, or undefined when it isn't a usable one. */
export function mac(value: unknown): string | undefined {
	const digits = String(value ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
	if (digits.length !== 12 || /^(0+|f+)$/.test(digits)) return undefined;
	return digits.match(/../g)!.join(':');
}

/** Serial numbers that vendors put on many machines identify nothing. */
export function serial(value: unknown): string | undefined {
	const found = String(value ?? '').trim();
	if (found.length < 4 || /^(0+|1234\w*|none|n\/a|unknown|default string|system serial number|to be filled.*|not specified|vmware-.*)$/i.test(found))
		return undefined;
	return found;
}

/** Leaves out what is not known. */
export const defined = <T>(values: Record<string, T | undefined>): Record<string, T> =>
	Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined && value !== '')) as Record<string, T>;
