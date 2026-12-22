<svelte:options customElement={{ tag: 'zammad-tickets-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { DataGrid, EmptyState, SearchBox, StatusBadge, type DataGridColumn, type GridSort } from '@atlas-cmdb/ui/components';
	import {
		failureMessage,
		formatDate,
		ownerName,
		priorityName,
		stateVariant,
		timeAgo,
		type ZammadPaginatedTickets,
		type ZammadTicketSummary
	} from './types.js';

	/** `/x/zammad/tickets`: search and review live Zammad tickets (the former core tickets page). */
	let { atlas }: { atlas?: AtlasContext } = $props();

	const PAGE_SIZE = 25;
	let query = $state('');
	let sort = $state<GridSort | null>({ column: 'updated_at', direction: 'desc' });
	let items = $state<ZammadTicketSummary[]>();
	let more = $state(false);
	let loading = $state(false);
	let failure = $state('');
	let request = 0;

	/** Column ids are the names Zammad sorts by. */
	const columns: DataGridColumn<ZammadTicketSummary>[] = [
		{ id: 'number', header: 'Number', sortable: true, sortFirst: 'desc', width: 100, muted: true, list: 'meta' },
		{ id: 'title', header: 'Title', grow: 3, minWidth: 180, list: 'title' },
		{ id: 'state_id', header: 'Status', cell: status, sortable: true, width: 150, list: 'status' },
		{ id: 'priority', header: 'Priority', value: (ticket) => priorityName(ticket.priority), width: 100, hideBelow: 900 },
		{ id: 'owner_id', header: 'Owner', value: ownerName, sortable: true, minWidth: 140, hideBelow: 640, list: 'meta' },
		{ id: 'updated_at', header: 'Updated', cell: updated, sortable: true, sortFirst: 'desc', width: 175, muted: true, list: 'end' }
	];

	async function load(offset = 0) {
		if (!atlas) return;
		const current = ++request;
		loading = true;
		failure = '';
		try {
			const result = await atlas.api.call<ZammadPaginatedTickets>('tickets', {
				text: query.trim(),
				limit: PAGE_SIZE,
				offset,
				sort: sort?.column,
				order: sort?.direction
			});
			if (current !== request) return;
			const known = new Set(offset ? items?.map((ticket) => ticket.id) : []);
			items = [...(offset ? (items ?? []) : []), ...result.items.filter((ticket) => !known.has(ticket.id))];
			next = offset + result.count;
			more = result.more;
		} catch (reason) {
			if (current === request) failure = failureMessage(reason, 'Could not load tickets.');
		} finally {
			if (current === request) loading = false;
		}
	}
	/** Where the next page starts. */
	let next = 0;

	// first load, and again (debounced) when the search changes
	let started = false;
	$effect(() => {
		void query;
		if (!atlas) return;
		const timer = setTimeout(() => load(), started ? 300 : 0);
		started = true;
		return () => clearTimeout(timer);
	});
</script>

{#snippet status(ticket: ZammadTicketSummary)}
	<StatusBadge label={ticket.state} variant={stateVariant(ticket.state)} />
{/snippet}

{#snippet updated(ticket: ZammadTicketSummary)}
	<span title={formatDate(ticket.updated_at)}>{timeAgo(ticket.updated_at) || formatDate(ticket.updated_at)}</span>
{/snippet}

{#snippet none()}
	{#if query.trim()}
		<EmptyState icon="search" title="No tickets found" description="Try other words, or a ticket number." />
	{:else}
		<EmptyState
			icon="ticket-perforated"
			title="No tickets"
			description="The connected Zammad account cannot see any tickets."
		/>
	{/if}
{/snippet}

<div class="atlas-stack">
	<SearchBox
		size="lg"
		bind:value={query}
		placeholder="Search by ticket number, title, customer, or content…"
		aria-label="Search tickets"
	/>
	<DataGrid
		label="Tickets"
		{columns}
		rows={items}
		{loading}
		error={failure}
		empty={none}
		bind:sort
		onsort={() => load()}
		onmore={more ? () => load(next) : null}
		onactivate={(ticket) => atlas?.navigate(`x/zammad/tickets/${ticket.id}`)}
	/>
</div>
