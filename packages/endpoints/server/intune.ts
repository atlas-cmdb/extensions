import type { JobContext } from '@atlas-cmdb/extension-sdk/server';
import { answerOf, mac, serial, text, type Entry } from '@atlas-cmdb/discovery';
import type { Endpoint } from './types.js';

type Device = {
	id: string;
	deviceName?: string;
	serialNumber?: string;
	wiFiMacAddress?: string;
	manufacturer?: string;
	model?: string;
	operatingSystem?: string;
	osVersion?: string;
};
type App = { displayName?: string; version?: string };
type Page<T> = { value: T[]; '@odata.nextLink'?: string };
type Answer = { id: string; status: number; headers?: Record<string, string>; body?: any };

const GRAPH = 'https://graph.microsoft.com';
const AT_ONCE = 20;
const FIELDS = 'id,deviceName,serialNumber,wiFiMacAddress,manufacturer,model,operatingSystem,osVersion';

const wait = (seconds: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, seconds * 1000);
		signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true });
	});

export async function intune(ctx: JobContext): Promise<Endpoint[]> {
	const signIn = await ctx.fetch(
		`https://login.microsoftonline.com/${encodeURIComponent(text(ctx.settings, 'tenant-id')!)}/oauth2/v2.0/token`,
		{
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'client_credentials',
				client_id: text(ctx.settings, 'client-id') ?? '',
				client_secret: text(ctx.settings, 'client-secret') ?? '',
				scope: `${GRAPH}/.default`
			}).toString()
		}
	);
	const { access_token } = JSON.parse(await answerOf(signIn, 'Signing in to Microsoft')) as { access_token: string };

	const graph = async <T>(url: string, body?: unknown): Promise<T> => {
		// a page link that leads elsewhere would take the token along
		if (new URL(url).origin !== GRAPH) throw new Error('Microsoft Graph gave a link to another site');
		for (let attempt = 0; ; attempt++) {
			const response = await ctx.fetch(url, {
				method: body ? 'POST' : 'GET',
				headers: { authorization: `Bearer ${access_token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
				...(body ? { body: JSON.stringify(body) } : {})
			});
			if (response.status !== 429 || attempt >= 5) return JSON.parse(await answerOf(response, 'Microsoft Graph')) as T;
			await wait(Math.min(Number(response.headers.get('retry-after')) || 10, 60), ctx.signal);
		}
	};
	const all = async <T>(first: string) => {
		const found: T[] = [];
		for (let url: string | undefined = first; url; ) {
			const page: Page<T> = await graph(url);
			found.push(...page.value);
			url = page['@odata.nextLink'];
		}
		return found;
	};

	const devices = await all<Device>(`${GRAPH}/v1.0/deviceManagement/managedDevices?$select=${FIELDS}`);
	const software = await apps(
		devices.map(({ id }) => id),
		(requests) => graph<{ responses: Answer[] }>(`${GRAPH}/beta/$batch`, { requests }).then(({ responses }) => responses),
		(url) => all<App>(url),
		(seconds) => wait(seconds, ctx.signal)
	);
	const unread = devices.length - software.size;
	if (unread) ctx.log(`Intune: the software of ${unread} of ${devices.length} endpoints could not be read`);
	return devices.map(
		(device): Endpoint => ({
			ref: device.id,
			name: device.deviceName || device.serialNumber || device.id,
			serial: serial(device.serialNumber),
			mac: mac(device.wiFiMacAddress),
			model: [device.manufacturer, device.model].filter(Boolean).join(' ') || undefined,
			os: [device.operatingSystem, device.osVersion].filter(Boolean).join(' ') || undefined,
			software: software.get(device.id)
		})
	);
}

/**
 * The detected apps of each device. Graph offers them per device in its beta only, in two forms;
 * tenants differ in which one works, so a device that refuses the first is asked the second way.
 */
async function apps(
	devices: string[],
	batch: (requests: { id: string; method: 'GET'; url: string }[]) => Promise<Answer[]>,
	all: (url: string) => Promise<App[]>,
	pause: (seconds: number) => Promise<void>
) {
	const found = new Map<string, Entry[]>();
	const forms = [
		(id: string) => `/deviceManagement/managedDevices/${id}/detectedApps`,
		(id: string) => `/deviceManagement/managedDevices/${id}?$select=id&$expand=detectedApps`
	];
	let left = devices;
	for (const form of forms) {
		const refused: string[] = [];
		let queue = left;
		for (let round = 0; queue.length && round < 6; round++) {
			const later: string[] = [];
			let seconds = 0;
			for (let start = 0; start < queue.length; start += AT_ONCE) {
				const ids = queue.slice(start, start + AT_ONCE);
				const answers = await batch(ids.map((id, index) => ({ id: String(index), method: 'GET', url: form(id) })));
				for (const { id: index, status, headers, body } of answers) {
					const id = ids[Number(index)]!;
					if (status === 429 || status === 503) {
						later.push(id);
						seconds = Math.max(seconds, Number(headers?.['Retry-After'] ?? headers?.['retry-after']) || 10);
					} else if (status === 200) {
						const next = body?.['@odata.nextLink'] ?? body?.['detectedApps@odata.nextLink'];
						const list = ((body?.value ?? body?.detectedApps ?? []) as App[]).concat(next ? await all(next) : []);
						found.set(
							id,
							list.flatMap(({ displayName, version }) => (displayName ? [{ name: displayName, version: version ?? '' }] : []))
						);
					} else refused.push(id);
				}
			}
			queue = later;
			if (queue.length) await pause(Math.min(seconds, 60));
		}
		left = refused;
		if (!left.length) break;
	}
	return found;
}
