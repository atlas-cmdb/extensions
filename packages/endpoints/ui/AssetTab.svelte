<svelte:options customElement={{ tag: 'endpoints-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import type { AssetView } from '../server/types.js';

	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const SHOWN = 200;
	let view = $state<AssetView | null>(null);
	let failure = $state('');
	let search = $state('');
	const id = $derived(context?.asset.id);
	const shown = $derived(
		(view?.entries ?? []).filter(({ name }) => name.toLowerCase().includes(search.trim().toLowerCase()))
	);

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

{#if failure}
	<p class="atlas-error" role="alert">{failure}</p>
{:else if !view}
	<p class="atlas-muted">Loading…</p>
{:else if !view.entries.length}
	<p class="atlas-muted">No software is known for this endpoint.</p>
{:else}
	<div class="atlas-stack">
		<input type="search" aria-label="Search software" placeholder="Search {view.entries.length} products" bind:value={search} />
		<div class="atlas-card">
			<table>
				<thead><tr><th>Software</th><th>Version</th></tr></thead>
				<tbody>
					{#each shown.slice(0, SHOWN) as entry (`${entry.name}|${entry.version}`)}
						<tr><td>{entry.name}</td><td>{entry.version || '–'}</td></tr>
					{:else}
						<tr><td colspan="2" class="atlas-muted">Nothing matches.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if shown.length > SHOWN}
			<p class="atlas-muted atlas-small">The first {SHOWN} of {shown.length} are listed. Search to find the others.</p>
		{/if}
	</div>
{/if}

<style>
	.atlas-card {
		padding: 0;
		overflow-x: auto;
	}
	p {
		margin: 0;
	}
</style>
