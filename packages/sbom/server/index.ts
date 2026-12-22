import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import * as sbom from './sbom.js';

createExtension({
	functions: {
		search: (input, ctx) => sbom.find(ctx, input),
		asset: (input, ctx) => sbom.asset(ctx, input),
		save: (input, ctx) => sbom.save(ctx, input),
		remove: (input, ctx) => sbom.remove(ctx, input),
		'find-component': (input, ctx) => sbom.findComponent(ctx, input),
		receive: (input, ctx) => sbom.receive(ctx, input)
	}
}).listen();
