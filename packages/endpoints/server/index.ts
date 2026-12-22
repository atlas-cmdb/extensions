import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import { asset, collect, report, search } from './endpoints.js';

createExtension({
	functions: {
		search: (input, ctx) => search(ctx, input),
		asset: (input, ctx) => asset(ctx, input),
		report: (input, ctx) => report(ctx, input)
	},
	jobs: { collect }
}).listen();
