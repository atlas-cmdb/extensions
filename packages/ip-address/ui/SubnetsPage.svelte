<svelte:options customElement={{ tag: 'ip-address-subnets-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, DataGrid, EmptyState, Icon, SearchBox, type DataGridColumn, type GridValue } from '@atlas-cmdb/ui/components';
	import { failureMessage, previewFields, type IpamSubnet, type IpamSubnets } from './types.js';

	/**
	 * Subnet overview at `/x/ip-address/subnets`. `data` is the result of the page's `load`
	 * function (`subnets`, run in the server part); Refresh calls it again.
	 */
	let { atlas, data }: { atlas?: AtlasContext; data?: IpamSubnets } = $props();

	let fresh = $state<IpamSubnets | null>(null);
	let loading = $state(false);
	let failure = $state('');
	let search = $state('');
	const current = $derived(fresh ?? data ?? null);
	const columns = $derived<DataGridColumn<IpamSubnet>[]>([
		{ id: 'name', header: 'Name', sortable: true, grow: 2, list: 'title' },
		...previewFields(current?.subnets ?? []).map((field) => ({
			id: `data.${field}`,
			header: field,
			value: (subnet: IpamSubnet) => subnet.data[field] as GridValue,
			sortable: true
		})),
		{ id: 'description', header: 'Description', muted: true, grow: 2, list: 'meta' }
	]);

	async function refresh() {
		if (!atlas) return;
		loading = true;
		failure = '';
		try {
			fresh = await atlas.api.call<IpamSubnets>('subnets');
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load subnets');
		} finally {
			loading = false;
		}
	}
</script>

{#snippet refreshButton()}
	<Button onclick={refresh} {loading} disabled={!atlas}>
		{#if !loading}<Icon icon="arrow-clockwise" margin="right" />{/if}Refresh
	</Button>
{/snippet}

{#snippet none()}
	<EmptyState icon="diagram-3" title="No subnets yet" description="Assets you add to the subnet category appear here." />
{/snippet}

<div class="atlas-stack">
	{#if current && !current.category}
		<div class="atlas-card">
			<EmptyState
				icon="diagram-3"
				title="No subnet category chosen"
				description="Choose the category that holds your subnets in the settings of this extension."
				actions={refreshButton}
			/>
		</div>
	{:else}
		<div class="tools">
			<div class="search">
				<SearchBox size="lg" bind:value={search} placeholder="Search subnets…" aria-label="Search subnets" />
			</div>
			{@render refreshButton()}
		</div>
		{#if current?.category}
			<span class="atlas-muted atlas-small">
				{current.subnets.length}
				{current.subnets.length === 1 ? 'subnet' : 'subnets'} in
				<strong>{current.category.path.join(' / ') || current.category.name}</strong>
			</span>
		{/if}
		<DataGrid
			label="Subnets"
			{columns}
			rows={current?.subnets}
			{loading}
			error={failure}
			{search}
			empty={none}
			onactivate={(subnet) => atlas?.openAsset(subnet.id)}
		/>
	{/if}
</div>

<style>
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-sm);
	}
	.search {
		flex: 1 1 14rem;
	}
</style>
