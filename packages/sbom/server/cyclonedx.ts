import type { Entry } from '@atlas-cmdb/discovery';

/** Reads a CycloneDX JSON document. No dependencies: the browser uses it too. */

type Component = {
	name?: unknown;
	group?: unknown;
	version?: unknown;
	type?: unknown;
	purl?: unknown;
	components?: unknown;
};
export type Sbom = { application?: string; version?: string; entries: Entry[] };

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function readSbom(input: unknown): Sbom {
	const document = input as { bomFormat?: unknown; components?: unknown; metadata?: { component?: Component } } | null;
	if (!document || typeof document !== 'object' || document.bomFormat !== 'CycloneDX')
		throw new Error('This is not a CycloneDX document in JSON.');
	const entries: Entry[] = [];
	const visit = (list: unknown, depth: number) => {
		if (!Array.isArray(list) || depth > 20) return;
		for (const component of list as Component[]) {
			if (!component || typeof component !== 'object') continue;
			// files are listed by the thousand and are not something to search for
			if (text(component.name) && component.type !== 'file') {
				const [, kind] = /^pkg:([^/]+)\//.exec(text(component.purl)) ?? [];
				entries.push({
					name: [text(component.group), text(component.name)].filter(Boolean).join('/'),
					version: text(component.version),
					kind: kind ?? (component.type === 'library' ? undefined : text(component.type) || undefined)
				});
			}
			visit(component.components, depth + 1);
		}
	};
	visit(document.components, 0);
	const main = document.metadata?.component;
	return { application: text(main?.name) || undefined, version: text(main?.version) || undefined, entries };
}
