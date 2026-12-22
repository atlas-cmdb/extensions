import { describe, expect, it } from 'vitest';
import { fakeAtlas } from '@atlas-cmdb/discovery/fake';
import { inventory } from '@atlas-cmdb/discovery';
import { readSbom } from '../server/cyclonedx.js';
import * as sbom from '../server/sbom.js';

const log4j = (version: string) => ({
	type: 'library', group: 'org.apache.logging.log4j', name: 'log4j-core', version,
	purl: `pkg:maven/org.apache.logging.log4j/log4j-core@${version}`
});
const document = (...components: unknown[]) => ({
	bomFormat: 'CycloneDX', specVersion: '1.6',
	metadata: { component: { type: 'application', name: 'shop', version: '4.2' } }, components
});
function setup(...names: string[]) {
	const atlas = fakeAtlas();
	for (const id of names) atlas.assets.set(id, { id, name: id, state: 'ACTIVE', category: 'apps', data: {} });
	return { atlas, ctx: { api: atlas.api, user: { permissions: ['content:edit'] } } };
}
const post = (path: string, body: unknown) =>
	({ endpoint: 'upload', method: 'POST', path, query: {}, headers: {}, body: typeof body === 'string' ? body : JSON.stringify(body) }) as const;

describe('CycloneDX', () => {
	it('reads nested components with their ecosystem, without files', () => {
		expect(readSbom(document({ ...log4j('2.17.1'), components: [{ type: 'library', name: 'inner' }] }, { type: 'file', name: 'a.txt' }, null))).toEqual({
			application: 'shop', version: '4.2',
			entries: [
				{ name: 'org.apache.logging.log4j/log4j-core', version: '2.17.1', kind: 'maven' },
				{ name: 'inner', version: '', kind: undefined }
			]
		});
		expect(() => readSbom({ spdxVersion: 'SPDX-2.3' })).toThrow('not a CycloneDX');
	});
});

describe('components', () => {
	it('tells which applications use a library, and which version', async () => {
		const { ctx, atlas } = setup('shop', 'crm', 'hidden');
		expect(await sbom.receive(ctx, post('shop', document(log4j('2.17.1'))))).toMatchObject({ status: 200, body: { components: 1 } });
		await sbom.save(ctx, { asset_id: 'crm', entries: [['maven', 'org.apache.logging.log4j/log4j-core', '2.1.0'], ['npm', 'lodash', '4.17.21']] });
		await sbom.save(ctx, { asset_id: 'hidden', entries: [['maven', 'org.apache.logging.log4j/log4j-core', '2.17.1']] });
		// someone who may not see one of them
		atlas.assets.delete('hidden');
		const { products, owners } = await sbom.find(ctx, { text: 'LOG4J' });
		expect(owners).toBe(2);
		expect(products).toEqual([{
			name: 'org.apache.logging.log4j/log4j-core', kind: 'maven', count: 2,
			versions: [
				{ version: '2.17.1', count: 1, assets: [{ id: 'shop', name: 'shop' }] },
				{ version: '2.1.0', count: 1, assets: [{ id: 'crm', name: 'crm' }] }
			]
		}]);
		// 2.1 is not 2.17
		expect((await sbom.findComponent(ctx, { name: 'log4j-core', version: '2.1' })).components[0]!.versions.map(({ version }) => version)).toEqual(['2.1.0']);
	});

	it('replaces and removes the list of an application', async () => {
		const { ctx, atlas } = setup('shop');
		const many = Array.from({ length: 3000 }, (_, i) => ['npm', `package-with-a-long-name-${i}`, '1.0.0']);
		await sbom.save(ctx, { asset_id: 'shop', entries: many });
		expect(atlas.collections.get('components')!.size).toBeGreaterThan(1);
		expect((await sbom.asset(ctx, { asset_id: 'shop' })).entries).toHaveLength(3000);
		await sbom.save(ctx, { asset_id: 'shop', entries: many.slice(0, 2) });
		expect(await sbom.asset(ctx, { asset_id: 'shop' })).toMatchObject({ imported: { count: 2, via: 'upload' }, can_edit: true });
		expect(atlas.collections.get('components')!.size).toBe(1);
		expect(await inventory(ctx.api, 'components').save('shop', [{ kind: 'npm', name: 'package-with-a-long-name-1', version: '1.0.0' }, { kind: 'npm', name: 'package-with-a-long-name-0', version: '1.0.0' }])).toBeNull();
		await sbom.remove(ctx, { asset_id: 'shop' });
		expect(await sbom.asset(ctx, { asset_id: 'shop' })).toMatchObject({ imported: null, entries: [] });
	});

	it('refuses what it can not use, with a reason', async () => {
		const { ctx } = setup('shop');
		expect(await sbom.receive(ctx, post('nope', document(log4j('1'))))).toMatchObject({ status: 404 });
		expect(await sbom.receive(ctx, post('shop', '{'))).toMatchObject({ status: 422, body: { error: 'The body is not JSON.' } });
		expect(await sbom.receive(ctx, post('shop', {}))).toMatchObject({ status: 422 });
		expect(await sbom.receive(ctx, post('shop', document()))).toMatchObject({ status: 422, body: { error: 'The document lists no components.' } });
		await expect(sbom.save(ctx, { asset_id: 'shop', entries: [['a', 1, 'c']] })).rejects.toThrow('not valid');
	});
});
