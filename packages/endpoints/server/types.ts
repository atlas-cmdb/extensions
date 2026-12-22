import type { Entry } from '@atlas-cmdb/discovery';

export type Endpoint = {
	/** stays the same between reports */
	ref: string;
	name: string;
	serial?: string;
	mac?: string;
	model?: string;
	os?: string;
	/** undefined when it could not be read this time */
	software?: Entry[];
};
export type AssetView = { entries: Entry[] };
