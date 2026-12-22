<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { DataGrid, EmptyState, SearchBox } from '@atlas-cmdb/ui/components';
	import type { IconName } from '@atlas-cmdb/ui/components';
	import type { Found, Product } from '../src/inventory.js';

	/** Searches products by name and version, and shows which assets have them. */
	let {
		atlas,
		data,
		product,
		products,
		owners,
		empty,
		icon = 'inbox'
	}: {
		atlas?: AtlasContext;
		data?: Found;
		/** what one is called, and several, such as `component` and `components` */
		product: string;
		products: string;
		/** what has them, such as `applications` */
		owners: string;
		/** shown when nothing has been collected yet */
		empty: string;
		icon?: IconName;
	} = $props();

	let fresh = $state<Found | null>(null);
	let text = $state('');
	let version = $state('');
	let failure = $state('');
	let busy = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let asked = 0;
	const current = $derived(fresh ?? data ?? null);
	const keyOf = (item: Product) => `${item.kind ?? ''}|${item.name}`;

	function search() {
		clearTimeout(timer);
		timer = setTimeout(async () => {
			const turn = ++asked;
			busy = true;
			failure = '';
			try {
				const found = await atlas!.api.call<Found>('search', { text, version });
				if (turn === asked) fresh = found;
			} catch (reason) {
				if (turn === asked) failure = reason instanceof Error ? reason.message : 'The search failed.';
			} finally {
				if (turn === asked) busy = false;
			}
		}, 300);
	}
	const versionsOf = (item: Product) => {
		const names = item.versions.slice(0, 3).map((entry) => entry.version || 'unknown').join(', ');
		return item.versions.length > 3 ? `${names} and ${item.versions.length - 3} more` : names;
	};
</script>

{#snippet name(item: Product)}
	{item.name}
	{#if item.kind}<span class="kind atlas-muted atlas-small">{item.kind}</span>{/if}
{/snippet}

{#snippet details(item: Product)}
	{#each item.versions as entry (entry.version)}
		<div class="version">
			<strong>{entry.version || 'Unknown version'}</strong>
			<span class="assets">
				{#each entry.assets as asset (asset.id)}
					<button type="button" data-variant="link" onclick={() => atlas?.openAsset(asset.id)}>{asset.name}</button>
				{/each}
				{#if entry.count > entry.assets.length}
					<span class="atlas-muted">and {entry.count - entry.assets.length} more</span>
				{/if}
			</span>
		</div>
	{/each}
{/snippet}

{#if current && !current.owners}
	<div class="atlas-card"><EmptyState {icon} title="No {products} yet" description={empty} /></div>
{:else}
	<div class="atlas-stack">
		<div class="tools">
			<div class="name">
				<SearchBox size="lg" aria-label="Name" placeholder="Search {products} by name…" bind:value={text} oninput={search} />
			</div>
			<div class="number">
				<SearchBox size="lg" icon="tag" aria-label="Version" placeholder="Any version" bind:value={version} oninput={search} />
			</div>
		</div>
		<span class="atlas-muted atlas-small" role="status">
			{busy || !current
				? 'Searching…'
				: `${current.total} ${current.total === 1 ? product : products} found, ${current.owners} ${owners} searched`}
		</span>
		<DataGrid
			label={products}
			rows={current?.products}
			rowKey={keyOf}
			loading={busy}
			error={failure}
			empty="Nothing matches"
			{details}
			columns={[
				{ id: 'name', header: 'Name', cell: name, sortable: true, grow: 2, list: 'title' },
				{ id: 'versions', header: 'Versions', value: versionsOf, grow: 2, list: 'meta' },
				{ id: 'count', header: 'Used by', sortable: true, sortFirst: 'desc', width: 110, align: 'end', list: 'end' }
			]}
		/>
		{#if current && current.total > current.products.length}
			<p class="atlas-muted atlas-small">The {current.products.length} most used are listed. Search to find the others.</p>
		{/if}
	</div>
{/if}

<style>
	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: var(--atlas-space-sm);
	}
	.name {
		flex: 3 1 16rem;
	}
	.number {
		flex: 1 1 10rem;
	}
	.kind {
		margin-left: var(--atlas-space-xs);
		font-weight: 400;
	}
	p {
		margin: 0;
	}
	.version {
		display: grid;
		grid-template-columns: minmax(8rem, 14rem) 1fr;
		gap: var(--atlas-space-md);
		padding: var(--atlas-space-xs) 0;
	}
	.version strong {
		overflow-wrap: anywhere;
	}
	.assets {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--atlas-space-md);
	}
</style>
