/**
 * Allow-list sanitiser for Zammad article HTML (core used DOMPurify's html profile without
 * `class` and `style`; this keeps the package free of runtime dependencies). It parses with
 * DOMParser, an inert document that runs no scripts and loads nothing, and keeps only
 * formatting elements, plain attributes and http(s)/mailto links.
 */

const ALLOWED = new Set(
	(
		'a abbr address b bdi bdo big blockquote br caption center cite code col colgroup dd del dfn div dl dt ' +
		'em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span ' +
		'strike strong sub sup table tbody td tfoot th thead tr tt u ul var wbr'
	).split(' ')
);
/** removed with their content; anything else unknown is unwrapped (its text stays) */
const DROPPED = new Set(
	(
		'script style iframe frame frameset object embed applet noscript template svg math form input button ' +
		'textarea select option link meta base title head audio video source track canvas dialog portal'
	).split(' ')
);
const ATTRIBUTES = new Set(
	'href src alt title width height colspan rowspan align valign dir lang cite datetime start reversed span scope headers abbr color face size border cellpadding cellspacing'.split(
		' '
	)
);
const SAFE_HREF = /^(https?:|mailto:|#)/i;
const SAFE_SRC = /^(https?:|data:image\/(png|gif|jpeg|webp);)/i;
const EMPTY_BLOCK = /\s*(<br\s*\/?>|<(?:p|div)>(?:\s*<br\s*\/?>)?\s*<\/(?:p|div)>)\s*/gi;

/**
 * `rewrite(value)` may replace a link or image URL (inline attachments → the attachment
 * function); it runs before the URL check.
 */
export function sanitizeArticleHtml(html: string, rewrite: (value: string) => string | null = () => null): string {
	const document = new DOMParser().parseFromString(html, 'text/html');
	clean(document.body, rewrite);
	return document.body.innerHTML
		.replace(new RegExp(`^(?:${EMPTY_BLOCK.source})+`, 'i'), '')
		.replace(new RegExp(`(?:${EMPTY_BLOCK.source})+$`, 'i'), '');
}

function clean(parent: Element, rewrite: (value: string) => string | null) {
	for (const node of [...parent.childNodes]) {
		if (node.nodeType === Node.COMMENT_NODE) {
			node.remove();
			continue;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) continue;
		const element = node as Element;
		const tag = element.localName;
		if (DROPPED.has(tag)) {
			element.remove();
			continue;
		}
		clean(element, rewrite);
		if (!ALLOWED.has(tag)) {
			element.replaceWith(...element.childNodes);
			continue;
		}
		for (const { name } of [...element.attributes]) if (!ATTRIBUTES.has(name)) element.removeAttribute(name);
		for (const name of ['href', 'src'] as const) {
			const value = element.getAttribute(name);
			if (value === null) continue;
			const rewritten = rewrite(value);
			const next = rewritten ?? value.trim();
			const safe = rewritten !== null || (name === 'href' ? SAFE_HREF : SAFE_SRC).test(next);
			if (safe) element.setAttribute(name, next);
			else element.removeAttribute(name);
		}
		if (tag === 'a') {
			element.setAttribute('target', '_blank');
			element.setAttribute('rel', 'noopener noreferrer');
		}
	}
}
