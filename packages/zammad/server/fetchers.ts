import type { AgentJobInput, FunctionContext } from '@atlas-cmdb/extension-sdk/server';
import { ZammadError } from './client.js';

/**
 * How the client reaches Zammad. `direct`: `ctx.fetch` through Atlas' egress gateway (scope
 * `net:setting:url`), which passes the `authorization` header to Zammad. `agent`: an Atlas
 * agent in the customer network runs `http.request` with a header credential, for a Zammad
 * that is not reachable from the Atlas cluster.
 */

type Fetch = typeof fetch;

/** The client's timeout aborts `init.signal`; the egress fetch has its own signal, so race it. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
	if (!signal) return promise;
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(signal.reason ?? new Error('aborted'));
		if (signal.aborted) return abort();
		signal.addEventListener('abort', abort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

export function directFetcher(fetch: FunctionContext['fetch']): Fetch {
	return ((input: URL | RequestInfo, init: RequestInit = {}) =>
		abortable(
			fetch(String(input), {
				...(init.method ? { method: init.method } : {}),
				headers: init.headers,
				...(init.body !== undefined ? { body: init.body } : {})
			}),
			init.signal
		)) as Fetch;
}

/** One `http.request` result row (ext/agent/internal/actions/http.go). */
export type AgentHttpResult = {
	status: number;
	headers?: Record<string, string>;
	body?: string;
	/** set when `body` is base64 (the response was not valid UTF-8) */
	encoding?: 'base64';
	/** the agent relays at most 512 KB of a response */
	truncated?: boolean;
};

export type AgentRunner = {
	run<T>(
		action: string,
		params: unknown,
		input?: AgentJobInput & { pollMs?: number; maxWaitMs?: number }
	): Promise<{ results: T[] }>;
};

// headers of the agent's answer the client reads; others are dropped (and cannot break Headers)
const RESPONSE_HEADERS = [
	'content-type',
	'content-disposition',
	'x-total-count',
	'retry-after',
	'etag',
	'last-modified'
];
const NO_BODY = new Set([204, 205, 304]);

/** An `http.request` result row as a fetch Response; truncation is an error, not a partial answer. */
export function agentResponse(row: AgentHttpResult | undefined): Response {
	if (!row || !Number.isInteger(row.status) || row.status < 200 || row.status > 599)
		throw new ZammadError({
			code: 'upstream',
			message: 'The Atlas agent returned no usable answer from Zammad.',
			status: 502
		});
	if (row.truncated)
		throw new ZammadError({
			code: 'invalid_response',
			message: 'Zammad’s answer is larger than the 512 KB an Atlas agent can relay.',
			status: 502
		});
	const headers = new Headers();
	for (const name of RESPONSE_HEADERS) {
		const value = row.headers?.[name];
		if (typeof value === 'string') headers.set(name, value.replace(/[\r\n]/g, ' '));
	}
	const body = Buffer.from(row.body ?? '', row.encoding === 'base64' ? 'base64' : 'utf8');
	return new Response(NO_BODY.has(row.status) ? null : body, { status: row.status, headers });
}

export function agentFetcher(agents: AgentRunner, options: { tags: string[]; credential?: string }): Fetch {
	return (async (input: URL | RequestInfo, init: RequestInit = {}) => {
		const headers: Record<string, string> = {};
		// the agent credential sets Authorization; never forward one from here
		for (const [name, value] of new Headers(init.headers))
			if (name !== 'authorization') headers[name] = value;
		const params = {
			method: init.method ?? 'GET',
			url: String(input),
			headers,
			...(typeof init.body === 'string' ? { body: init.body } : {}),
			timeout_ms: 10_000
		};
		let results: AgentHttpResult[];
		try {
			({ results } = await abortable(
				agents.run<AgentHttpResult>('http.request', params, {
					tags: options.tags,
					...(options.credential ? { credential: options.credential } : {}),
					timeoutSeconds: 30,
					// nobody needs these jobs in the history; Atlas deletes them once read
					ephemeral: true,
					maxWaitMs: 12_000
				}),
				init.signal
			));
		} catch (error) {
			if (init.signal?.aborted) throw error;
			throw agentError(error);
		}
		return agentResponse(results[0]);
	}) as Fetch;
}

/** An Atlas API error of the agent job (409: no agent can run it, 403: not allowed) as a ZammadError. */
function agentError(error: unknown): ZammadError {
	const status = (error as { status?: unknown })?.status;
	const detail = error instanceof Error ? error.message : String(error);
	if (status === 504)
		return new ZammadError({ code: 'timeout', message: 'The Atlas agent did not answer in time.', status: 504 });
	if (status === 403)
		return new ZammadError({
			code: 'permission',
			// Atlas gives Viewers no agent scopes
			message: /scope/i.test(detail)
				? 'Atlas reaches Zammad through an agent here, and Viewers cannot use agents. Ask a manager for the Editor role.'
				: `Atlas agent jobs are not allowed: ${detail}`,
			status: 403
		});
	return new ZammadError({
		code: 'upstream',
		message: `No Atlas agent could reach Zammad: ${detail}`,
		status: 502
	});
}
