<svelte:options customElement={{ tag: 'zammad-asset-tickets' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { Button, DataGrid, EmptyState, Icon, StatusBadge, type DataGridColumn } from '@atlas-cmdb/ui/components';
	import Finder from './Finder.svelte';
	import {
		failureMessage,
		formatDate,
		priorityName,
		stateVariant,
		timeAgo,
		type AssetTickets,
		type ZammadPaginatedTickets,
		type ZammadTicketSummary
	} from './types.js';

	/** Asset tab: the Zammad tickets linked to this asset, with a count badge on the tab. */
	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const element = $host();
	let result = $state<AssetTickets | null>(null);
	let failure = $state('');
	let busy = $state(false);
	const canEdit = $derived(!!atlas?.user.permissions.includes('content:edit'));
	const assetId = $derived(context?.asset.id);

	async function load() {
		if (!atlas || !assetId) return;
		try {
			result = await atlas.api.call<AssetTickets>('asset-tickets', { asset_id: assetId });
			failure = '';
			count(element, result.tickets.length);
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load Zammad tickets.');
		}
	}

	$effect(() => {
		load();
	});

	async function findTickets(text: string) {
		const page = await atlas!.api.call<ZammadPaginatedTickets>('tickets', { text, limit: 10 });
		const linked = new Set(result?.tickets.map((ticket) => ticket.id));
		return page.items.filter((ticket) => !linked.has(ticket.id));
	}

	async function change(ticket: ZammadTicketSummary, link: boolean) {
		if (!atlas || !assetId || busy) return false;
		if (!link && !(await atlas.confirm(`Unlink ticket #${ticket.number} from this asset?`))) return false;
		busy = true;
		try {
			await atlas.api.call(link ? 'link-ticket' : 'unlink-ticket', { ticket_id: ticket.id, asset_id: assetId });
			atlas.toast(link ? `Ticket #${ticket.number} linked` : `Ticket #${ticket.number} unlinked`, 'success');
			await load();
			return true;
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not change the link.'), 'danger');
			return false;
		} finally {
			busy = false;
		}
	}

	const columns = $derived<DataGridColumn<ZammadTicketSummary>[]>([
		{ id: 'title', header: 'Title', cell: title, sortable: true, grow: 3, minWidth: 200, list: 'title' },
		{ id: 'state', header: 'Status', cell: status, sortable: true, width: 150, list: 'status' },
		{ id: 'priority', header: 'Priority', value: (ticket) => priorityName(ticket.priority), width: 100, hideBelow: 700, muted: true },
		{ id: 'updated_at', header: 'Updated', cell: updated, sortable: true, sortFirst: 'desc', width: 150, muted: true, hideBelow: 560, list: 'meta' },
		{ id: 'actions', header: '', cell: actions, width: 100, align: 'end', list: 'end' }
	]);
</script>

{#snippet title(ticket: ZammadTicketSummary)}
	{ticket.title} <span class="number">#{ticket.number}</span>
{/snippet}

{#snippet status(ticket: ZammadTicketSummary)}
	<StatusBadge label={ticket.state} variant={stateVariant(ticket.state)} />
{/snippet}

{#snippet updated(ticket: ZammadTicketSummary)}
	<span title={formatDate(ticket.updated_at)}>{timeAgo(ticket.updated_at) || formatDate(ticket.updated_at)}</span>
{/snippet}

{#snippet actions(ticket: ZammadTicketSummary)}
	<Button size="sm" transparent href={ticket.zammad_url} target="_blank" rel="noreferrer" title="Open in Zammad" aria-label="Open ticket #{ticket.number} in Zammad">
		<Icon icon="box-arrow-up-right" />
	</Button>
	{#if canEdit && result?.source === 'package'}
		<Button size="sm" transparent disabled={busy} title="Unlink" aria-label="Unlink ticket #{ticket.number}" onclick={() => change(ticket, false)}>
			<Icon icon="x-lg" />
		</Button>
	{/if}
{/snippet}

{#snippet none()}
	<EmptyState
		icon="ticket-perforated"
		title="No tickets linked"
		description="Tickets that are linked to this asset in Zammad appear here."
		compact
	/>
{/snippet}

<div class="atlas-stack">
	{#if result?.source === 'missing'}
		<div class="atlas-card">
			<EmptyState
				icon="plug"
				title="Tickets cannot be linked yet"
				description="Install the Atlas package in Zammad first. The settings of this extension show what to enter there."
			/>
		</div>
	{:else}
		{#if result && canEdit}
			<Finder
				placeholder="Find a ticket to link…"
				nothing="No other ticket found"
				disabled={busy}
				find={findTickets}
				name={(ticket) => `#${ticket.number} · ${ticket.title}`}
				onlink={(ticket) => change(ticket, true)}
			/>
		{/if}
		<DataGrid
			label="Zammad tickets"
			{columns}
			rows={result?.tickets}
			error={failure}
			empty={none}
			onactivate={(ticket) => atlas?.navigate(`x/zammad/tickets/${ticket.id}`)}
		/>
	{/if}
</div>

<style>
	.number {
		margin-left: var(--atlas-space-xs);
		color: var(--atlas-color-text-muted);
		font-weight: 400;
	}
</style>
