<svelte:options customElement={{ tag: 'zammad-asset-tickets' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import {
		failureMessage,
		formatDate,
		type AssetTickets,
		type ZammadPaginatedTickets,
		type ZammadTicketSummary
	} from './types.js';

	/** Asset tab: the Zammad tickets linked to this asset, with a count badge on the tab. */
	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const host = $host();
	let result = $state<AssetTickets | null>(null);
	let failure = $state('');
	let search = $state('');
	let found = $state<ZammadTicketSummary[]>([]);
	let busy = $state(false);
	const canEdit = $derived(!!atlas?.user.permissions.includes('content:edit'));
	const assetId = $derived(context?.asset.id);

	async function load() {
		if (!atlas || !assetId) return;
		try {
			result = await atlas.api.call<AssetTickets>('asset-tickets', { asset_id: assetId });
			failure = '';
			count(host, result.tickets.length);
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load Zammad tickets.');
		}
	}

	$effect(() => {
		load();
	});

	async function findTickets() {
		if (!atlas || !search.trim()) return;
		try {
			const page = await atlas.api.call<ZammadPaginatedTickets>('tickets', { text: search, limit: 10 });
			const linked = new Set(result?.tickets.map((ticket) => ticket.id));
			found = page.items.filter((ticket) => !linked.has(ticket.id));
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not search tickets.'), 'danger');
		}
	}

	async function change(ticket: ZammadTicketSummary, link: boolean) {
		if (!atlas || !assetId || busy) return;
		if (!link && !(await atlas.confirm(`Unlink ticket #${ticket.number} from this asset?`))) return;
		busy = true;
		try {
			await atlas.api.call(link ? 'link-ticket' : 'unlink-ticket', { ticket_id: ticket.id, asset_id: assetId });
			found = [];
			search = '';
			atlas.toast(link ? `Ticket #${ticket.number} linked` : `Ticket #${ticket.number} unlinked`, 'success');
			await load();
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not change the link.'), 'danger');
		} finally {
			busy = false;
		}
	}
</script>

<section class="atlas-stack">
	<div>
		<h3>Zammad tickets</h3>
		<span class="atlas-muted atlas-small">
			Tickets linked to this asset in Zammad.
		</span>
	</div>

	{#if failure}
		<div class="atlas-card">
			<strong>Could not load tickets</strong>
			<p class="atlas-error" role="alert">{failure}</p>
		</div>
	{:else if !result}
		<p class="atlas-muted">Loading live tickets…</p>
	{:else if result.source === 'missing'}
		<div class="atlas-card atlas-muted">
			The Atlas package is not installed in Zammad, so tickets cannot be linked to assets yet. Install it in
			Zammad; this extension's settings panel shows what to enter.
		</div>
	{:else if result.tickets.length === 0}
		<div class="atlas-card atlas-muted">No Zammad ticket references this asset.</div>
	{:else}
		{#each result.tickets as ticket (ticket.id)}
			<div class="atlas-card ticket">
				<div>
					<strong>#{ticket.number} · {ticket.title}</strong>
					<span class="atlas-muted atlas-small block">
						{ticket.group ?? 'No group'} · Updated {formatDate(ticket.updated_at)}
					</span>
				</div>
				<div class="atlas-row">
					<span><span class="atlas-badge">{ticket.state}</span> <span class="atlas-badge">{ticket.priority}</span></span>
					<span class="actions">
						<button type="button" data-size="sm" onclick={() => atlas?.navigate(`x/zammad/tickets/${ticket.id}`)}>Details</button>
						<a href={ticket.zammad_url} target="_blank" rel="noreferrer">Zammad ↗</a>
						{#if canEdit && result.source === 'package'}
							<button type="button" data-size="sm" disabled={busy} onclick={() => change(ticket, false)}>Unlink</button>
						{/if}
					</span>
				</div>
			</div>
		{/each}
	{/if}

	{#if result && canEdit && result.source === 'package'}
		<form class="atlas-row link" onsubmit={(event) => (event.preventDefault(), findTickets())}>
			<input type="search" placeholder="Find a ticket to link…" bind:value={search} />
			<button type="submit" data-size="sm">Search</button>
		</form>
		{#each found as ticket (ticket.id)}
			<div class="atlas-row">
				<span>#{ticket.number} · {ticket.title}</span>
				<button type="button" data-size="sm" data-variant="primary" disabled={busy} onclick={() => change(ticket, true)}>Link</button>
			</div>
		{/each}
	{/if}
</section>

<style>
	h3,
	p {
		margin: 0;
	}
	.ticket {
		display: grid;
		gap: var(--atlas-space-sm);
	}
	.block {
		display: block;
	}
	.actions {
		display: inline-flex;
		align-items: center;
		gap: var(--atlas-space-sm);
	}
	.link {
		justify-content: flex-start;
	}
</style>
