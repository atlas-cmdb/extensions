import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import { listSubnets, summary } from './ipam.js';

createExtension({
	functions: {
		subnets: (_input, ctx) => listSubnets(ctx.api, ctx.settings),
		summary: (_input, ctx) => summary(ctx.api, ctx.settings)
	}
}).listen();
