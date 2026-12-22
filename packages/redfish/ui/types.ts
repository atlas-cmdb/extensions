/** Shared by the server part and the UI elements. */

/** A discovered system (record of the `systems` collection). */
export type SystemData = {
	endpoint: string;
	system_path: string;
	chassis_path: string | null;
	name?: string;
	model?: string;
	serial?: string;
	manufacturer?: string;
	power_state?: string;
	health?: string;
	synced_at: string;
	/** the linked Atlas asset, if any */
	asset_id: string | null;
	asset_name: string | null;
	/** True after an editor links or unlinks this system. */
	manual_link?: boolean;
};

/** A configured BMC (record of the `endpoints` collection). */
export type EndpointData = {
	endpoint: string;
	added_at: string;
	/** discovery still running on an agent (the page polls `discovery-status`) */
	job_id: string | null;
	synced_at: string | null;
	/** why the last scheduled discovery failed */
	error: string | null;
};

export type RedfishSystem = SystemData & { id: string };
export type RedfishEndpoint = EndpointData & { id: string; systems: number };

/** One live reading, as `contributes.metrics` expects it. */
export type Reading = {
	item_id: string;
	name: string;
	value: string | number | boolean | null;
	unit?: string;
	status?: 'ok' | 'warning' | 'critical' | 'unknown';
};

export type SystemsView = { configured: boolean; endpoints: RedfishEndpoint[]; systems: RedfishSystem[] };

export type AddResult = { endpoint: string; systems: number; queued?: true; job?: string };

export type AssetSystems = { systems: RedfishSystem[]; readings: Reading[] };

export type AssetMatch = { id: string; name: string; description: string | null };

export const failureMessage = (reason: unknown, fallback: string) =>
	reason instanceof Error ? reason.message : fallback;

export function healthVariant(health: string): 'success' | 'warning' | 'danger' | 'default' {
	const value = health.toLowerCase();
	return value === 'ok' ? 'success' : value === 'warning' ? 'warning' : value === 'critical' ? 'danger' : 'default';
}

export const formatDate = (value: string) =>
	new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
