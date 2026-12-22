import { createHash, createHmac } from 'node:crypto';

export type Keys = { id: string; secret: string };
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const mac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();
const encode = (value: string) =>
	encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** A GET of an AWS query API, signed with Signature Version 4. */
export function signed(
	host: string,
	service: string,
	region: string,
	params: Record<string, string>,
	keys: Keys,
	now = new Date()
) {
	const query = Object.entries(params)
		.map(([key, value]) => [encode(key), encode(value)] as const)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map((pair) => pair.join('='))
		.join('&');
	const time = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
	const day = time.slice(0, 8);
	const scope = `${day}/${region}/${service}/aws4_request`;
	const headers = 'host;x-amz-date';
	const request = ['GET', '/', query, `host:${host}\nx-amz-date:${time}\n`, headers, sha('')].join('\n');
	const toSign = ['AWS4-HMAC-SHA256', time, scope, sha(request)].join('\n');
	const key = [region, service, 'aws4_request'].reduce(
		(derived, part) => mac(derived, part),
		mac(`AWS4${keys.secret}`, day)
	);
	return {
		url: `https://${host}/?${query}`,
		headers: {
			'x-amz-date': time,
			authorization: `AWS4-HMAC-SHA256 Credential=${keys.id}/${scope}, SignedHeaders=${headers}, Signature=${mac(key, toSign).toString('hex')}`
		}
	};
}
