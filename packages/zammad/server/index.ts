import {
	AtlasApiError,
	createExtension,
	ExtensionError,
	type ExtensionFunction
} from '@atlas-cmdb/extension-sdk/server';
import { ZammadError } from './client.js';
import { inbound } from './inbound.js';
import {
	assetTickets,
	attachment,
	calendarTickets,
	changeLink,
	deleteMapping,
	findAssets,
	health,
	listTickets,
	mappingData,
	setMapping,
	ticketView
} from './tickets.js';

/** Zammad's and the Atlas API's errors as answers the user may see (status and message). */
const guarded =
	(fn: ExtensionFunction): ExtensionFunction =>
	async (input, ctx) => {
		try {
			return await fn(input, ctx);
		} catch (error) {
			if (error instanceof ZammadError) throw new ExtensionError(error.error.status, error.message);
			if (error instanceof AtlasApiError)
				throw new ExtensionError(error.status >= 500 ? 502 : error.status, error.message);
			throw error;
		}
	};

createExtension({
	functions: {
		tickets: guarded((input, ctx) => listTickets(ctx, input)),
		ticket: guarded((input, ctx) => ticketView(ctx, input)),
		'asset-tickets': guarded((input, ctx) => assetTickets(ctx, input)),
		health: guarded((_input, ctx) => health(ctx)),
		'members-and-mappings': guarded((_input, ctx) => mappingData(ctx)),
		'set-mapping': guarded((input, ctx) => setMapping(ctx, input)),
		'delete-mapping': guarded((input, ctx) => deleteMapping(ctx, input)),
		'link-ticket': guarded((input, ctx) => changeLink(ctx, input, true)),
		'unlink-ticket': guarded((input, ctx) => changeLink(ctx, input, false)),
		'find-assets': guarded((input, ctx) => findAssets(ctx, input)),
		attachment: guarded((input, ctx) => attachment(ctx, input)),
		'calendar-tickets': guarded((input, ctx) => calendarTickets(ctx, input)),
		inbound: (request, ctx) => inbound(request, ctx)
	}
}).listen();
