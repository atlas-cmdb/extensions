import type { JsonRequest } from '@atlas-cmdb/discovery';

export type Json = <T>(url: string, request?: JsonRequest) => Promise<T>;
export type Power = 'on' | 'off' | 'suspended' | undefined;
export type Machine = {
	ref: string;
	name: string;
	host?: string;
	power: Power;
	/** the hypervisor can't tell its size and power now, so what is known stays */
	partial?: boolean;
	cpus?: number;
	memoryBytes?: number;
	/** only looked up for machines that are new */
	mac?: string;
	uuid?: string;
};
export type Inventory = {
	platform: string;
	clusters: { ref: string; name: string }[];
	hosts: { ref: string; name: string; cluster?: string; online?: boolean }[];
	machines: Machine[];
};
/** Reads one address. `isNew` tells which machines need their identifiers looked up. */
export type Reader = (address: string, json: Json, isNew: (ref: string) => boolean) => Promise<Inventory>;
