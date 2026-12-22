<svelte:options customElement={{ tag: 'ip-address-settings' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, Card, Icon, StatusBadge } from '@atlas-cmdb/ui/components';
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

<Card title="Subnets" description="The assets this extension shows as subnets">
	{#snippet header()}
		{#if summary}
			<StatusBadge
				label={summary.category ? 'Ready' : 'Not set up'}
				variant={summary.category ? 'success' : 'warning'}
				dot
			/>
		{/if}
	{/snippet}
	{#if failure}
		<p class="atlas-error" role="alert">
			<Icon icon="exclamation-triangle" margin="right" />Could not read the subnet category: {failure}
		</p>
	{:else if !summary}
		<p class="atlas-muted" role="status"><Icon icon="arrow-repeat" spin margin="right" />Loading…</p>
	{:else if !summary.category}
		<p>
			Choose the category that holds your subnets under <strong>Subnet Category</strong> above and save.
		</p>
	{:else}
		<div class="found">
			<p>
				<strong>{summary.count}</strong>
				{summary.count === 1 ? 'subnet' : 'subnets'} in
				<strong>{summary.category.path.join(' / ') || summary.category.name}</strong>
			</p>
			<Button size="sm" onclick={() => atlas?.navigate('x/ip-address/subnets')}>
				Open subnets<Icon icon="arrow-right" margin="left" />
			</Button>
		</div>
	{/if}
</Card>

<style>
	p {
		margin: 0;
	}
	.found {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--atlas-space-sm) var(--atlas-space-md);
	}
</style>
