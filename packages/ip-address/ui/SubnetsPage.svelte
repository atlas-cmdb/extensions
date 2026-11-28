<svelte:options customElement={{ tag: 'ip-address-subnets-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { failureMessage, previewFields, type IpamSubnets } from './types.js';

	/**
	 * Subnet overview at `/x/ip-address/subnets`. `data` is the result of the page's `load`
	 * function (`subnets`, run in the server part); Refresh calls it again.
	 */
	let { atlas, data }: { atlas?: AtlasContext; data?: IpamSubnets } = $props();

	let fresh = $state<IpamSubnets | null>(null);
	let loading = $state(false);
	let failure = $state('');
	const current = $derived(fresh ?? data ?? null);
	const columns = $derived(previewFields(current?.subnets ?? []));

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

	const format = (value: unknown) =>
		value === null || value === undefined
			? ''
			: typeof value === 'object'
				? JSON.stringify(value)
				: String(value);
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

	{#if failure}
		<p class="atlas-error" role="alert">{failure}</p>
	{/if}

	{#if !current}
		<p class="atlas-muted">Loading…</p>
	{:else if !current.category}
		<div class="atlas-card atlas-muted">
			No subnet category is configured. Choose one in the IP Address Management settings of this
			organization.
		</div>
	{:else if current.subnets.length === 0}
		<div class="atlas-card atlas-muted">The subnet category has no assets yet.</div>
	{:else}
		<div class="atlas-card table-card">
			<table>
				<thead>
					<tr>
						<th>Name</th>
						{#each columns as column (column)}<th>{column}</th>{/each}
						<th>Description</th>
					</tr>
				</thead>
				<tbody>
					{#each current.subnets as subnet (subnet.id)}
						<tr>
							<td>
								<button type="button" data-variant="link" onclick={() => atlas?.openAsset(subnet.id)}>
									{subnet.name}
								</button>
							</td>
							{#each columns as column (column)}<td>{format(subnet.data[column])}</td>{/each}
							<td class="atlas-muted">{subnet.description ?? ''}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	.table-card {
		padding: 0;
		overflow-x: auto;
	}
</style>
