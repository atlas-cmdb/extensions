<svelte:options customElement={{ tag: 'ip-address-subnets-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { DataGrid, SearchBox, type DataGridColumn, type GridValue } from '@atlas-cmdb/ui/components';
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

<div class="atlas-stack">
	<div class="atlas-row">
		<div>
			{#if current?.category}
				<span class="atlas-muted">
					Assets in <strong>{current.category.path.join(' / ') || current.category.name}</strong>
				</span>
			{/if}
		</div>
		<button type="button" data-size="sm" onclick={refresh} disabled={loading || !atlas}>
			{loading ? 'Refreshing…' : 'Refresh'}
		</button>
	</div>

	{#if current && !current.category}
		<div class="atlas-card atlas-muted">
			No subnet category is configured. Choose one in the IP Address Management settings of this
			organization.
		</div>
	{:else}
		{#if current?.subnets.length}
			<SearchBox size="lg" bind:value={search} placeholder="Search subnets…" aria-label="Search subnets" />
		{/if}
		<DataGrid
			label="Subnets"
			{columns}
			rows={current?.subnets}
			{loading}
			error={failure}
			{search}
			empty="The subnet category has no assets yet"
			onactivate={(subnet) => atlas?.openAsset(subnet.id)}
		/>
	{/if}
</div>
