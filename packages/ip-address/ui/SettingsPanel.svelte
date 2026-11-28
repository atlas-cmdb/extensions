<svelte:options customElement={{ tag: 'ip-address-settings' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { failureMessage, type IpamSummary } from './types.js';

	/** Shown below the settings form: what the extension reads, with a link to the overview. */
	let { atlas }: { atlas?: AtlasContext } = $props();

	let summary = $state<IpamSummary | null>(null);
	let failure = $state('');

	$effect(() => {
		if (!atlas) return;
		atlas.api
			.call<IpamSummary>('summary')
			.then((result) => (summary = result))
			.catch((reason) => (failure = failureMessage(reason, 'Unavailable')));
	});
</script>

<section class="atlas-stack">
	<h3>IP Address Management</h3>
	{#if failure}
		<p class="atlas-error" role="alert">Could not read the subnet category: {failure}</p>
	{:else if !summary}
		<p class="atlas-muted">Loading…</p>
	{:else if !summary.category}
		<p class="atlas-muted">
			No subnet category is configured yet. Choose the category that holds your subnets under
			<strong>Subnet Category</strong> above and save.
		</p>
	{:else}
		<p>
			Reading <strong>{summary.count}</strong>
			{summary.count === 1 ? 'subnet' : 'subnets'} from
			<strong>{summary.category.path.join(' / ') || summary.category.name}</strong>.
		</p>
		<button type="button" data-variant="primary" onclick={() => atlas?.navigate('x/ip-address/subnets')}>
			Open subnet overview
		</button>
	{/if}
</section>

<style>
	section {
		align-items: flex-start;
		gap: var(--atlas-space-sm);
	}

	h3,
	p {
		margin: 0;
	}
</style>
