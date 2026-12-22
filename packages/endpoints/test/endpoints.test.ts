import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { asset, collect, licensed, report, search } from '../server/endpoints.js';

const settings = { 'endpoint-category': 'laptops', 'tracked-software': ['Microsoft Visio*', 'Adobe Acrobat'] };
const post = (body: unknown) =>
	({ endpoint: 'osquery', method: 'POST', path: '', query: {}, headers: {}, body: JSON.stringify(body) }) as const;
const laptop = (name: string, software: unknown[]) => ({
	system_info: [{ uuid: `UUID-${name}`, hostname: `${name}.local`, computer_name: name, hardware_serial: `SER-${name}`, hardware_vendor: 'Apple', hardware_model: 'Mac15,3' }],
	os_version: [{ name: 'macOS', version: '15.1' }],
	interface_details: [{ mac: '00:00:00:00:00:00' }, { mac: 'a4:83:e7:00:00:01' }],
	software
});

describe('osquery', () => {
	it('registers what endpoints report, and finds software by version', async () => {
		const atlas = fakeAtlas({ switched: ['laptops'] });
		const ctx = atlas.ctx(settings);
		expect(await report(ctx, post(laptop('ada', [
			{ bundle_name: 'Microsoft Visio', name: 'Visio.app', bundle_short_version: '16.9' },
			{ name: 'Zed.app', bundle_short_version: '1.0' }, { name: 'gone', version: '1', status: 'deinstall ok config-files' }
		])))).toMatchObject({ status: 202, body: { software: 2 } });
		await report(ctx, post(laptop('alan', [{ name: 'Zed.app', bundle_short_version: '1.10' }])));
		await collect(ctx);
		expect(atlas.asset('ada')!.data).toEqual({
			serial_number: 'SER-ada', mac_address: 'a4:83:e7:00:00:01', 'endpoints.model': 'Apple Mac15,3',
			'endpoints.operating_system': 'macOS 15.1', 'endpoints.licensed_software': ['Microsoft Visio']
		});
		const { products, owners } = await search(ctx, { text: 'zed' });
		expect(owners).toBe(2);
		expect(products[0]).toMatchObject({ name: 'Zed', count: 2, versions: [{ version: '1.10' }, { version: '1.0' }] });
		expect((await search(ctx, { text: 'zed', version: '1.1' })).products).toEqual([]);
		expect((await asset(ctx, { asset_id: atlas.asset('ada')!.id })).entries.map(({ name }) => name)).toEqual(['Microsoft Visio', 'Zed']);
	});

	it('forgets an endpoint that stopped reporting', async () => {
		const atlas = fakeAtlas();
		const ctx = atlas.ctx(settings);
		await report(ctx, post(laptop('ada', [{ name: 'Zed' }])));
		await collect(ctx);
		for (const row of atlas.collections.get('reports')!.values()) row.data.at = '2020-01-01T00:00:00Z';
		await collect(ctx);
		expect(atlas.collections.get('reports')!.size).toBe(0);
		expect((await search(ctx, {})).owners).toBe(0);
	});

	it('explains what is missing in a report', async () => {
		const { ctx } = fakeAtlas();
		expect(await report(ctx(), post({ software: [] }))).toMatchObject({ status: 422, body: { error: expect.stringContaining('uuid') } });
		expect(licensed(['*', 'C++ Tools*'], [{ name: 'C++ Tools 2022', version: '' }])).toEqual(['C++ Tools']);
	});
});

describe('Intune', () => {
	const device = (id: string) => ({ id, deviceName: id, serialNumber: `SER-${id}`, operatingSystem: 'Windows', osVersion: '10.0', manufacturer: 'Dell', model: 'XPS' });
	function graph(answer: (url: string) => any) {
		const atlas = fakeAtlas({ switched: ['laptops'] });
		const fetch = async (url: string, init: any = {}) => {
			if (url.includes('login.')) return Response.json({ access_token: 'bearer' });
			if (url.endsWith('$batch'))
				// answers may come in any order
				return Response.json({ responses: JSON.parse(init.body).requests.map(({ id, url }: any) => ({ id, ...answer(url) })).reverse() });
			return Response.json(url.includes('page2') ? { value: [device('b')] } : { value: [device('a')], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2' });
		};
		return { atlas, ctx: { ...atlas.ctx({ ...settings, 'tenant-id': 't' }), fetch, signal: new AbortController().signal } };
	}

	it('reads devices and their apps, whichever form the tenant accepts', async () => {
		const { atlas, ctx } = graph((url) =>
			url.includes('/b') && !url.includes('$expand')
				? { status: 400 }
				: { status: 200, body: { [url.includes('$expand') ? 'detectedApps' : 'value']: [{ displayName: 'Adobe Acrobat', version: url.includes('/b') ? '2' : '1' }] } }
		);
		await collect(ctx);
		expect(atlas.asset('b')!.data).toMatchObject({ serial_number: 'SER-b', 'endpoints.licensed_software': ['Adobe Acrobat'] });
		expect((await search(ctx, { text: 'acrobat' })).products[0]!.versions.map(({ version }) => version)).toEqual(['2', '1']);
	});

	it('keeps the known software of a device it can not read', async () => {
		let works = true;
		const { atlas, ctx } = graph(() => (works ? { status: 200, body: { value: [{ displayName: 'Adobe Acrobat' }] } } : { status: 403 }));
		await collect(ctx);
		works = false;
		await collect(ctx);
		expect(atlas.asset('a')!.data['endpoints.licensed_software']).toEqual(['Adobe Acrobat']);
		expect((await search(ctx, {})).products).toHaveLength(1);
		expect(atlas.log.join('\n')).toContain('the software of 2 of 2 endpoints could not be read');
	});

	it('shows a failing sign-in as a failed run', async () => {
		const { ctx } = graph(() => ({ status: 200 }));
		await expect(collect({ ...ctx, fetch: async () => new Response('{}', { status: 401 }) })).rejects.toThrow('Signing in to Microsoft answered 401');
	});
});
