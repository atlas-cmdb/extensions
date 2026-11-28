import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import { results, scan, summary } from './scan.js';

createExtension({
	functions: {
		results: (input, ctx) => results(ctx.api, input),
		summary: (_input, ctx) => summary(ctx.api)
	},
	jobs: { scan }
}).listen();
