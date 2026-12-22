/** Shared by the server part and the UI elements (ported from core's `#lib/types/zammad.ts`). */
export type ZammadUpstreamErrorCode =
	| 'authentication'
	| 'permission'
	| 'not_found'
	| 'rate_limit'
	| 'timeout'
	| 'invalid_response'
	| 'upstream';

export type ZammadUpstreamError = {
	code: ZammadUpstreamErrorCode;
	message: string;
	status: number;
	retry_after?: number;
};

export type ZammadAttachment = {
	id?: number;
	filename: string;
	size?: number;
	mime_type?: string;
};

export type ZammadAtlasUser = {
	id: string;
	given_name: string | null;
	family_name: string | null;
	email: string;
	profile_picture: string | null;
};

export type ZammadArticle = {
	id: number;
	subject?: string;
	body: string;
	content_type: string;
	from?: string;
	to?: string;
	cc?: string;
	internal: boolean;
	created_at: string;
	created_by?: string;
	atlas_created_by?: ZammadAtlasUser;
	attachments: ZammadAttachment[];
};

export type ZammadTicketSummary = {
	id: number;
	number: string;
	title: string;
	state: string;
	priority: string;
	group?: string;
	owner?: string;
	atlas_owner?: ZammadAtlasUser;
	customer?: string;
	created_at: string;
	updated_at: string;
	linked_asset_ids: string[];
	zammad_url: string;
};

export type ZammadTicketDetail = ZammadTicketSummary & { articles: ZammadArticle[] };

export type ZammadPaginatedTickets = {
	items: ZammadTicketSummary[];
	page: number;
	per_page: number;
	count: number;
	/** all matching tickets, or those seen so far when Zammad does not count them */
	total: number;
	more: boolean;
};

export type ZammadHealth = { ok: true; message: string };

export type TicketSort = 'state_id' | 'number' | 'owner_id' | 'updated_at';
export type SortOrder = 'asc' | 'desc';

/** `health`: the connection check plus whether Zammad has the Atlas package (ticket links). */
export type HealthResult = ZammadHealth & { route: 'direct' | 'agent'; atlas_package: boolean | null };

/** An Atlas asset linked to a ticket, as the ticket page shows it. */
export type LinkedAsset = { id: string; name: string };

/** `ticket`: the ticket with its articles, the Atlas assets it is linked to, and how links work. */
export type TicketView = ZammadTicketDetail & {
	assets: LinkedAsset[];
	/** true when Zammad has the Atlas package, so links can be changed from Atlas */
	links_managed: boolean;
};

/** `asset-tickets`: tickets linked to an asset; `source` says where the links came from. */
export type AssetTickets = { tickets: ZammadTicketSummary[]; source: 'package' | 'missing' };

export type AtlasMember = {
	id: string;
	given_name: string | null;
	family_name: string | null;
	email: string;
	picture: string | null;
};

/** `members-and-mappings`, also the answer of `set-mapping` and `delete-mapping`. */
export type UserMappingData = {
	mappings: Record<string, string>;
	owners: string[];
	members: AtlasMember[];
};

export const failureMessage = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

export function stateVariant(state: string): 'success' | 'warning' | 'info' | 'default' {
	const value = state.toLowerCase();
	if (value.includes('closed')) return 'success';
	if (value.includes('pending')) return 'warning';
	if (value.includes('open') || value.includes('new')) return 'info';
	return 'default';
}

/** Zammad numbers its priorities: "2 normal". */
export function priorityName(priority: string): string {
	const name = priority.replace(/^\d+\s+/, '');
	return name.charAt(0).toUpperCase() + name.slice(1);
}

export const userName = (user?: { given_name: string | null; family_name: string | null; email: string }) =>
	[user?.given_name, user?.family_name].filter(Boolean).join(' ') || user?.email || 'Unknown user';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The Atlas user, else Zammad's login; `-` is Zammad's nobody, single sign-on logins can be a UUID. */
export function ownerName(ticket: Pick<ZammadTicketSummary, 'owner' | 'atlas_owner'>): string {
	if (ticket.atlas_owner) return userName(ticket.atlas_owner);
	if (!ticket.owner || ticket.owner === '-') return 'Unassigned';
	return UUID.test(ticket.owner) ? `User ${ticket.owner.slice(0, 8)}` : ticket.owner;
}

export function formatDate(value: string | undefined): string {
	const date = value ? new Date(value) : null;
	return date && !Number.isNaN(date.getTime())
		? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
		: '';
}

export function timeAgo(value: string, now = Date.now()): string {
	const seconds = Math.round((now - Date.parse(value)) / 1000);
	if (!Number.isFinite(seconds)) return '';
	const units: [number, Intl.RelativeTimeFormatUnit][] = [
		[60, 'second'],
		[60, 'minute'],
		[24, 'hour'],
		[30, 'day'],
		[12, 'month'],
		[Infinity, 'year']
	];
	let amount = seconds;
	for (const [size, unit] of units) {
		if (Math.abs(amount) < size)
			return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-Math.round(amount), unit);
		amount /= size;
	}
	return '';
}

export function attachmentSize(bytes?: number) {
	if (!bytes) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The attachment id of an inline reference to one of this article's Zammad attachments
 * (`/api/v1/ticket_attachment/<ticket>/<article>/<attachment>`), or null. Such references only
 * work with the Zammad token, so the article body points them at the `attachment` function.
 */
export function inlineAttachmentId(value: string, ticketId: number, articleId: number): number | null {
	let url: URL;
	try {
		url = new URL(value, 'https://zammad.invalid');
	} catch {
		return null;
	}
	const match = /^\/api\/v1\/ticket_attachment\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
	if (!match || Number(match[1]) !== ticketId || Number(match[2]) !== articleId) return null;
	return Number(match[3]);
}
