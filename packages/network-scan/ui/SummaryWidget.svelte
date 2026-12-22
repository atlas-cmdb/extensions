<svelte:options customElement={{ tag: 'network-scan-summary' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Icon, Progress } from '@atlas-cmdb/ui/components';
	import { failureMessage, formatTime, type ScanSummary } from './types.js';

	/** Dashboard widget: addresses online of those scanned, and when the last scan ran. */
	let { atlas }: { atlas?: AtlasContext } = $props();

	let summary = $state<ScanSummary | null>(null);
	let failure = $state('');

	$effect(() => {
		if (!atlas) return;
		let cancelled = false;
		atlas.api
			.call<ScanSummary>('summary')
			.then((result) => {
				if (!cancelled) summary = result;
			})
			.catch((reason) => {
				if (!cancelled) failure = failureMessage(reason, 'Unavailable');
			});
		return () => {
			cancelled = true;
		};
	});
</script>

<button
	type="button"
	class="widget"
	onclick={() => atlas?.navigate('x/network-scan/scan')}
	disabled={!atlas}
>
	{#if failure}
		<span class="atlas-muted">Scan results unavailable</span>
	{:else if !summary}
		<span class="atlas-muted">Loading…</span>
	{:else if summary.total === 0}
		<span class="atlas-muted">No scan results yet</span>
	{:else}
		<span class="count">
			<Icon icon="broadcast" />
			<span>{summary.online}<span class="atlas-muted total">{` of ${summary.total} online`}</span></span>
		</span>
		<span class="bar">
			<Progress value={summary.online} max={summary.total} barHeight="6px" aria-label="Addresses online" />
		</span>
		{#if summary.last_scan}
			<span class="atlas-muted atlas-small">Last scan {formatTime(summary.last_scan)}</span>
		{/if}
	{/if}
</button>

<style>
	/* the whole widget is a tap target: reset the base button look */
	.widget {
		flex-direction: column;
		align-items: flex-start;
		justify-content: center;
		width: 100%;
		height: 100%;
		min-height: 5rem;
		padding: 0;
		border: 0;
		background: none;
		text-align: left;
	}

	.widget:hover:not(:disabled) {
		background: none;
	}

	.count {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		font-size: 1.8rem;
		font-weight: 700;
		line-height: 1;
	}

	.count :global(.atlas-icon) {
		color: var(--atlas-color-primary);
		font-size: 1.4rem;
	}

	.bar {
		width: 100%;
		max-width: 16rem;
		margin: 0.35rem 0 0.15rem;
	}

	.total {
		font-size: 1rem;
		font-weight: 400;
	}
</style>
