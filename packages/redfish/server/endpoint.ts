export class RedfishDeviceError extends Error {
	constructor(
		message: string,
		public readonly status: 400 | 409 | 502
	) {
		super(message);
		this.name = 'RedfishDeviceError';
	}
}

/**
 * Accept a hostname/IP (optionally with an HTTPS scheme and port) and return
 * the authority used by the Redfish client.
 */
export function normalizeRedfishEndpoint(input: string): string {
	const value = input.trim();
	if (!value) throw new RedfishDeviceError('Enter a BMC hostname or IP address.', 400);

	let url: URL;
	try {
		url = new URL(value.includes('://') ? value : `https://${value}`);
	} catch {
		throw new RedfishDeviceError('Enter a valid BMC hostname or IP address.', 400);
	}

	if (url.protocol !== 'https:') {
		throw new RedfishDeviceError('The BMC endpoint must use HTTPS.', 400);
	}
	if (url.username || url.password) {
		throw new RedfishDeviceError('Do not include credentials in the BMC endpoint.', 400);
	}
	if (url.pathname !== '/' || url.search || url.hash) {
		throw new RedfishDeviceError('Enter only the BMC hostname or IP address, without a path.', 400);
	}

	return url.host;
}

/** Supports JSON arrays and comma-separated values written by older configs. */
export function parseRedfishEndpoints(value: unknown): string[] {
	const values = Array.isArray(value) ? value : [value];
	return values
		.flatMap((entry) => String(entry ?? '').split(','))
		.map((entry) => entry.trim())
		.filter(Boolean);
}

export function hasRedfishEndpoint(endpoints: string[], candidate: string): boolean {
	const normalizedCandidate = normalizeRedfishEndpoint(candidate).toLowerCase();
	return endpoints.some((endpoint) => {
		try {
			return normalizeRedfishEndpoint(endpoint).toLowerCase() === normalizedCandidate;
		} catch {
			return endpoint.trim().toLowerCase() === normalizedCandidate;
		}
	});
}
