import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import {
	addEndpoint,
	discover,
	discoveryStatus,
	link,
	listSystems,
	metrics,
	removeEndpoint,
	searchAssets,
	systemForAsset,
	unlink
} from './functions.js';

createExtension({
	functions: {
		systems: (_input, ctx) => listSystems(ctx),
		'add-endpoint': addEndpoint,
		'discovery-status': discoveryStatus,
		'remove-endpoint': removeEndpoint,
		'search-assets': searchAssets,
		link,
		unlink,
		'system-for-asset': systemForAsset,
		metrics
	},
	jobs: { discover }
}).listen();
