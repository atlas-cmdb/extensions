/** Shared by the server part and the UI elements. */
export type PingRow = {
	ip: string;
	online: boolean;
	error: string | null;
	/** average round trip of the last scan */
	latency_ms: number | null;
	packet_loss: number | null;
	/** when the address last answered; null if it never did */
	last_seen: string | null;
	/** when the address was last scanned */
	scanned_at: string;
	/** an asset whose name or data holds this address */
	asset: { id: string; name: string } | null;
};

export type ScanSummary = {
	total: number;
	online: number;
	last_scan: string | null;
	/** more addresses are stored than were read */
	truncated: boolean;
};

export type ScanResults = ScanSummary & { rows: PingRow[] };

export const failureMessage = (reason: unknown, fallback: string) =>
	reason instanceof Error ? reason.message : fallback;

export const formatTime = (value: string | null) =>
	value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
