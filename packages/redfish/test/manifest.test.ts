import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { extensionManifestSchema } from '@atlas-cmdb/extension-sdk';

it('shares only functions that read, and that every member may use', () => {
	const manifest = extensionManifestSchema.parse(
		JSON.parse(readFileSync(new URL('../atlas-extension.json', import.meta.url), 'utf8'))
	);
	const shared = manifest.functions.filter((fn) => fn.shared);
	expect(shared.map((fn) => fn.name)).toEqual(['systems', 'system-for-asset']);
	expect(shared.every((fn) => (fn.permission ?? 'organization:view') === 'organization:view')).toBe(true);
});
