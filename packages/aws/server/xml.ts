/** An element of an AWS answer. These have no attributes that matter, comments or CDATA. */
export type Element = { name: string; text: string; children: Element[] };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string) =>
	value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) =>
		code[0] === '#'
			? String.fromCodePoint(code[1]!.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)))
			: (ENTITIES[code] ?? whole)
	);

export function parse(xml: string): Element {
	const root: Element = { name: '', text: '', children: [] };
	const open = [root];
	for (const [, closing, name, empty, text] of xml.matchAll(/<(\/?)([\w:.-]+)[^>]*?(\/?)>([^<]*)/g)) {
		if (closing) open.pop();
		else {
			const element: Element = { name: name!, text: empty ? '' : decode(text!), children: [] };
			open.at(-1)?.children.push(element);
			if (!empty) open.push(element);
		}
	}
	if (open.length !== 1 || !root.children[0]) throw new Error('AWS did not answer with XML');
	return root.children[0];
}
/** The element at a path of names, such as `find(row, 'instanceState', 'name')`. */
export const find = (element: Element | undefined, ...path: string[]): Element | undefined =>
	path.reduce<Element | undefined>((at, name) => at?.children.find((child) => child.name === name), element);
export const value = (element: Element | undefined, ...path: string[]) => find(element, ...path)?.text.trim() || undefined;
/** The entries of a list element. */
export const entries = (element: Element | undefined, ...path: string[]) => find(element, ...path)?.children ?? [];
