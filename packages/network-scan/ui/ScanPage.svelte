<svelte:options customElement={{ tag: 'network-scan-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, CheckboxInput, DataGrid, EmptyState, Icon, SearchBox, StatusBadge, type DataGridColumn } from '@atlas-cmdb/ui/components';
	import { failureMessage, formatTime, type PingRow, type ScanResults } from './types.js';

	/**
	 * Scan results at `/x/network-scan/scan`. `data` is the result of the page's `load`
	 * function (`results`, run in the server part); Refresh calls it again. The scan itself is
	 * the `scan` job (schedule and "Run now" on the extension's Configure page).
	 */
	let { atlas, data }: { atlas?: AtlasContext; data?: ScanResults } = $props();

	let fresh = $state<ScanResults | null>(null);
	let loading = $state(false);
	let failure = $state('');
	let onlineOnly = $state(false);
	let search = $state('');
	const current = $derived(fresh ?? data ?? null);
	const rows = $derived((current?.rows ?? []).filter((row) => !onlineOnly || row.online));

	async function refresh() {
		if (!atlas) return;
		loading = true;
		failure = '';
		try {
			fresh = await atlas.api.call<ScanResults>('results');
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load the scan results');
		} finally {
			loading = false;
		}
	}

	const columns: DataGridColumn<PingRow>[] = [
		{ id: 'ip', header: 'IP address', cell: address, sortable: true, minWidth: 140, list: 'title' },
		{ id: 'online', header: 'Status', value: (row) => (row.online ? 'Online' : 'Offline'), cell: status, sortable: true, minWidth: 110, list: 'status' },
		{ id: 'latency_ms', header: 'Latency', cell: latency, sortable: true, width: 110, align: 'end', list: 'meta' },
		{ id: 'last_seen', header: 'Last seen', value: (row) => row.last_seen && new Date(row.last_seen), cell: seen, sortable: true, sortFirst: 'desc', minWidth: 170, muted: true, hideBelow: 760, list: 'end' },
		{ id: 'asset', header: 'Asset', value: (row) => row.asset?.name, cell: asset, sortable: true, minWidth: 140, list: 'meta' }
	];
</script>

{#snippet address(row: PingRow)}<code>{row.ip}</code>{/snippet}

{#snippet status(row: PingRow)}
	<StatusBadge label={row.online ? 'Online' : 'Offline'} variant={row.online ? 'success' : 'default'} dot />
	{#if row.error}<span class="atlas-muted atlas-small" title={row.error}>{row.error}</span>{/if}
{/snippet}

{#snippet latency({ latency_ms: value }: PingRow)}
	{value === null ? '' : `${value < 10 ? value.toFixed(2) : Math.round(value)} ms`}
{/snippet}

{#snippet seen(row: PingRow)}
	<span title={`Scanned ${formatTime(row.scanned_at)}`}>{row.last_seen ? formatTime(row.last_seen) : 'never'}</span>
{/snippet}

{#snippet asset(row: PingRow)}
	{#if row.asset}
		<button type="button" data-variant="link" onclick={() => atlas?.openAsset(row.asset!.id)}>{row.asset.name}</button>
	{/if}
{/snippet}

{#snippet refreshButton()}
	<Button onclick={refresh} {loading} disabled={!atlas}>
		{#if !loading}<Icon icon="arrow-clockwise" margin="right" />{/if}Refresh
	</Button>
{/snippet}

<div class="atlas-stack">
	{#if current?.total === 0}
		<div class="atlas-card">
			{#if failure}<p class="atlas-error" role="alert">{failure}</p>{/if}
			<EmptyState
				icon="broadcast"
				title="Nothing scanned yet"
				description="Enter the subnets in the settings of this extension and run the job “Scan subnets” there, or wait for its schedule."
				actions={refreshButton}
			/>
		</div>
	{:else}
		<div class="tools">
			<div class="search">
				<SearchBox size="lg" bind:value={search} placeholder="Search by address or asset…" aria-label="Search addresses" />
			</div>
			<CheckboxInput bind:value={onlineOnly}>Online only</CheckboxInput>
			{@render refreshButton()}
		</div>
		{#if current}
			<span class="atlas-muted atlas-small">
				<strong>{current.online}</strong> of {current.total} addresses online{current.last_scan
					? ` · last scan ${formatTime(current.last_scan)}`
					: ''}{current.truncated ? ` · only the first ${current.total} are shown` : ''}
			</span>
		{/if}
		<DataGrid
			label="Scanned addresses"
			{columns}
			rows={current && rows}
			rowKey={(row) => row.ip}
			{loading}
			error={failure}
			{search}
			empty="No address is online"
		/>
	{/if}
</div>

<style>
	p {
		margin: 0;
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-sm) var(--atlas-space-md);
	}
	.search {
		flex: 1 1 18rem;
	}
</style>
