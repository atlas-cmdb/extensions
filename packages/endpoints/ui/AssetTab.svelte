<svelte:options customElement={{ tag: 'endpoints-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { DataGrid, EmptyState, SearchBox } from '@atlas-cmdb/ui/components';
	import type { AssetView } from '../server/types.js';

	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	let view = $state<AssetView | null>(null);
	let failure = $state('');
	let search = $state('');
	const id = $derived(context?.asset.id);

	$effect(() => {
		if (!atlas || !id) return;
		atlas.api
			.call<AssetView>('asset', { asset_id: id })
			.then((found) => {
				view = found;
				count($host(), found.entries.length);
			})
			.catch((reason) => (failure = reason instanceof Error ? reason.message : 'The software could not be loaded.'));
	});
</script>

{#snippet none()}
	<EmptyState
		icon="laptop"
		title="No software known"
		description="It appears here once Intune or osquery has reported this endpoint."
	/>
{/snippet}

<div class="atlas-stack">
	{#if view?.entries.length}
		<SearchBox size="lg" aria-label="Search software" placeholder="Search {view.entries.length} {view.entries.length === 1 ? 'product' : 'products'}…" bind:value={search} />
	{/if}
	<DataGrid
		label="Software"
		rows={view?.entries}
		rowKey={(entry) => `${entry.name}|${entry.version}`}
		error={failure}
		empty={none}
		{search}
		columns={[
			{ id: 'name', header: 'Software', sortable: true, grow: 2, list: 'title' },
			{ id: 'version', header: 'Version', sortable: true, list: 'meta' }
		]}
	/>
</div>
