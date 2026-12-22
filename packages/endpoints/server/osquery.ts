import { ExtensionError } from '@atlas-cmdb/extension-sdk/server';
import { mac, serial, type Entry } from '@atlas-cmdb/discovery';
import type { Endpoint } from './types.js';

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] =>
	(Array.isArray(value) ? value : value ? [value] : []).filter((row): row is Row => !!row && typeof row === 'object');
const text = (row: Row | undefined, ...names: string[]) => {
	for (const name of names) {
		const value = row?.[name];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return undefined;
};

/** A report of one endpoint: rows of osquery's own tables, as `osqueryi --json` prints them. */
export function readReport(input: unknown): Endpoint {
	const report = (input ?? {}) as { system_info?: unknown; os_version?: unknown; interface_details?: unknown; software?: unknown };
	const [system] = rows(report.system_info);
	const [os] = rows(report.os_version);
	const number = serial(text(system, 'hardware_serial'));
	const ref = text(system, 'uuid') ?? number;
	const name = text(system, 'computer_name', 'hostname');
	if (!ref || !name) throw new ExtensionError(422, 'system_info needs a uuid and a hostname.');
	if (!Array.isArray(report.software)) throw new ExtensionError(422, 'software must be a list of rows.');
	const software = rows(report.software).flatMap((row): Entry[] => {
		// what dpkg remembers of a removed package
		if (text(row, 'status') && !/ installed$/.test(text(row, 'status')!)) return [];
		const name = text(row, 'bundle_name', 'display_name', 'name')?.replace(/\.app$/, '');
		return name ? [{ name, version: text(row, 'bundle_short_version', 'bundle_version', 'version') ?? '' }] : [];
	});
	return {
		ref: ref.toLowerCase(),
		name,
		serial: number,
		mac: rows(report.interface_details).map((row) => mac(row.mac)).find(Boolean),
		model: [text(system, 'hardware_vendor'), text(system, 'hardware_model')].filter(Boolean).join(' ') || undefined,
		os: [text(os, 'name'), text(os, 'version')].filter(Boolean).join(' ') || undefined,
		software
	};
}
