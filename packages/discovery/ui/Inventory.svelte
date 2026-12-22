<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import type { Found, Product } from '../src/inventory.js';

	/** Searches products by name and version, and shows which assets have them. */
	let {
		atlas,
		data,
		product,
		products,
		owners,
		empty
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
	} = $props();

	let fresh = $state<Found | null>(null);
	let text = $state('');
	let version = $state('');
	let failure = $state('');
	let busy = $state(false);
	let open = $state<string[]>([]);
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
	const toggle = (key: string) => (open = open.includes(key) ? open.filter((item) => item !== key) : [...open, key]);
</script>

{#if !current}
	<p class="atlas-muted">Loading…</p>
{:else if !current.owners}
	<div class="atlas-card atlas-muted">{empty}</div>
{:else}
	<div class="atlas-stack">
		<div class="tools">
			<label>Name <input type="search" placeholder="Part of the name" bind:value={text} oninput={search} /></label>
			<label>Version <input type="search" class="short" placeholder="Any" bind:value={version} oninput={search} /></label>
			<span class="atlas-muted atlas-small" role="status">
				{busy
					? 'Searching…'
					: `${current.total} ${current.total === 1 ? product : products} found, ${current.owners} ${owners} searched`}
			</span>
		</div>
		{#if failure}<p class="atlas-error" role="alert">{failure}</p>{/if}
		<div class="atlas-card table-card">
			{#if current.products.length}
				<table>
					<thead><tr><th>Name</th><th>Versions</th><th class="number">Used by</th></tr></thead>
					<tbody>
						{#each current.products as item (keyOf(item))}
							{@const key = keyOf(item)}
							<tr>
								<td>
									<button type="button" data-variant="link" aria-expanded={open.includes(key)} onclick={() => toggle(key)}>{item.name}</button>
									{#if item.kind}<span class="atlas-muted atlas-small">{item.kind}</span>{/if}
								</td>
								<td>
									{item.versions.slice(0, 3).map((entry) => entry.version || 'unknown').join(', ')}{item.versions.length > 3
										? ` and ${item.versions.length - 3} more`
										: ''}
								</td>
								<td class="number">{item.count}</td>
							</tr>
							{#if open.includes(key)}
								<tr class="details">
									<td colspan="3">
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
									</td>
								</tr>
							{/if}
						{/each}
					</tbody>
				</table>
			{:else}
				<p class="empty atlas-muted">Nothing matches.</p>
			{/if}
		</div>
		{#if current.total > current.products.length}
			<p class="atlas-muted atlas-small">The {current.products.length} most used are listed. Search to find the others.</p>
		{/if}
	</div>
{/if}

<style>
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: var(--atlas-space-md);
	}
	.tools input {
		width: 18rem;
		max-width: 100%;
	}
	.tools input.short {
		width: 9rem;
	}
	.table-card {
		padding: 0;
		overflow-x: auto;
	}
	.empty {
		padding: var(--atlas-space-md);
	}
	p {
		margin: 0;
	}
	.number {
		text-align: right;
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
