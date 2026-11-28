<svelte:options customElement={{ tag: 'network-scan-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { failureMessage, formatTime, type ScanResults } from './types.js';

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

	const latency = (value: number | null) =>
		value === null ? '' : `${value < 10 ? value.toFixed(2) : Math.round(value)} ms`;
</script>

<div class="atlas-stack">
	<div class="atlas-row">
		<div>
			{#if current && current.total > 0}
				<span class="atlas-muted">
					<strong>{current.online}</strong> of {current.total} addresses online{#if current.last_scan}
						· last scan {formatTime(current.last_scan)}{/if}
				</span>
			{/if}
		</div>
		<div class="atlas-row actions">
			<label class="atlas-small">
				<input type="checkbox" bind:checked={onlineOnly} /> Online only
			</label>
			<button type="button" data-size="sm" onclick={refresh} disabled={loading || !atlas}>
				{loading ? 'Refreshing…' : 'Refresh'}
			</button>
		</div>
	</div>

	{#if failure}
		<p class="atlas-error" role="alert">{failure}</p>
	{/if}

	{#if !current}
		<p class="atlas-muted">Loading…</p>
	{:else if current.total === 0}
		<div class="atlas-card atlas-muted">
			No scan results yet. Configure the subnets in the Network Scan settings of this organization
			and run the <strong>Scan subnets</strong> job, or wait for its schedule.
		</div>
	{:else}
		{#if current.truncated}
			<p class="atlas-muted atlas-small">Showing the first {current.total} addresses.</p>
		{/if}
		<div class="atlas-card table-card">
			<table>
				<thead>
					<tr>
						<th>IP address</th>
						<th>Status</th>
						<th>Latency</th>
						<th>Last seen</th>
						<th>Asset</th>
					</tr>
				</thead>
				<tbody>
					{#each rows as row (row.ip)}
						<tr>
							<td><code>{row.ip}</code></td>
							<td>
								<span class="atlas-badge" class:online={row.online}>
									{row.online ? 'Online' : 'Offline'}
								</span>
								{#if row.error}<span class="atlas-muted atlas-small">{row.error}</span>{/if}
							</td>
							<td>{latency(row.latency_ms)}</td>
							<td class="atlas-muted" title={`Scanned ${formatTime(row.scanned_at)}`}>
								{row.last_seen ? formatTime(row.last_seen) : 'never'}
							</td>
							<td>
								{#if row.asset}
									<button
										type="button"
										data-variant="link"
										onclick={() => atlas?.openAsset(row.asset!.id)}
									>
										{row.asset.name}
									</button>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	.actions {
		gap: var(--atlas-space-md);
	}

	.table-card {
		padding: 0;
		overflow-x: auto;
	}

	.online {
		background: var(--color-success);
		color: var(--color-success-contrast);
	}
</style>
