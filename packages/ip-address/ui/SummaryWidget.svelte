<svelte:options customElement={{ tag: 'ip-address-summary' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Icon } from '@atlas-cmdb/ui/components';
	import { failureMessage, type IpamSummary } from './types.js';

	/** Dashboard widget: number of subnets in the configured category. */
	let { atlas }: { atlas?: AtlasContext } = $props();

	let summary = $state<IpamSummary | null>(null);
	let failure = $state('');

	$effect(() => {
		if (!atlas) return;
		let cancelled = false;
		atlas.api
			.call<IpamSummary>('summary')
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
	onclick={() => atlas?.navigate('x/ip-address/subnets')}
	disabled={!atlas}
>
	{#if failure}
		<span class="atlas-muted">Subnets unavailable</span>
	{:else if !summary}
		<span class="atlas-muted">Loading…</span>
	{:else if !summary.category}
		<span class="atlas-muted">No subnet category configured</span>
	{:else}
		<span class="count"><Icon icon="diagram-3" />{summary.count}</span>
		<span class="atlas-muted atlas-small"
			>{summary.count === 1 ? 'subnet' : 'subnets'} in {summary.category.name}</span
		>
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
</style>
