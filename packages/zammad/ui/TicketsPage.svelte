<svelte:options customElement={{ tag: 'zammad-tickets-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import {
		failureMessage,
		formatDate,
		stateVariant,
		timeAgo,
		userName,
		type SortOrder,
		type TicketSort,
		type ZammadPaginatedTickets,
		type ZammadTicketSummary
	} from './types.js';

	/** `/x/zammad/tickets`: search and review live Zammad tickets (the former core tickets page). */
	let { atlas }: { atlas?: AtlasContext } = $props();

	const PAGE_SIZE = 25;
	let query = $state('');
	let sort = $state<TicketSort>('updated_at');
	let order = $state<SortOrder>('desc');
	let items = $state<ZammadTicketSummary[]>([]);
	let total = $state(0);
	let loading = $state(false);
	let failure = $state('');
	let request = 0;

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
				sort,
				order
			});
			if (current !== request) return;
			items = offset === 0 ? result.items : [...items, ...result.items];
			total = result.total;
		} catch (reason) {
			if (current === request) failure = failureMessage(reason, 'Could not load tickets.');
		} finally {
			if (current === request) loading = false;
		}
	}

	// first load, and again (debounced) when the search changes
	let started = false;
	$effect(() => {
		void query;
		if (!atlas) return;
		if (!started) {
			started = true;
			load();
			return;
		}
		const timer = setTimeout(() => load(), 300);
		return () => clearTimeout(timer);
	});

	function changeSort(next: TicketSort) {
		order = next === sort ? (order === 'asc' ? 'desc' : 'asc') : next === 'updated_at' ? 'desc' : 'asc';
		sort = next;
		load();
	}

	const arrow = (column: TicketSort) => (sort !== column ? '↕' : order === 'asc' ? '↑' : '↓');
	const open = (ticket: ZammadTicketSummary) => atlas?.navigate(`x/zammad/tickets/${ticket.id}`);
</script>

<div class="atlas-stack">
	<div class="atlas-row">
		<input
			type="search"
			placeholder="Search by ticket number, title, customer, or content…"
			bind:value={query}
			aria-label="Search tickets"
		/>
		<span class="atlas-badge">{total} accessible</span>
	</div>

	{#if failure}
		<div class="atlas-card">
			<strong>Zammad is unavailable</strong>
			<p class="atlas-error" role="alert">{failure}</p>
		</div>
	{:else if !items.length && loading}
		<p class="atlas-muted">Loading tickets…</p>
	{:else if !items.length}
		<div class="atlas-card atlas-muted">
			{query ? 'No tickets found. Try a different ticket number, title, or customer.' : 'The Zammad account has no accessible tickets.'}
		</div>
	{:else}
		<div class="atlas-card table-card">
			<table>
				<thead>
					<tr>
						<th><button type="button" data-variant="link" onclick={() => changeSort('state_id')}>Status {arrow('state_id')}</button></th>
						<th><button type="button" data-variant="link" onclick={() => changeSort('number')}>Ticket {arrow('number')}</button></th>
						<th class="wide"><button type="button" data-variant="link" onclick={() => changeSort('owner_id')}>Owner {arrow('owner_id')}</button></th>
						<th><button type="button" data-variant="link" onclick={() => changeSort('updated_at')}>Updated {arrow('updated_at')}</button></th>
					</tr>
				</thead>
				<tbody>
					{#each items as ticket (ticket.id)}
						<tr onclick={() => open(ticket)} class="clickable">
							<td>
								<span class="atlas-badge state" data-state={stateVariant(ticket.state)}>{ticket.state}</span>
								<span class="atlas-muted atlas-small block">{ticket.priority}</span>
							</td>
							<td class="title">
								<span class="atlas-muted atlas-small block">#{ticket.number}</span>
								<button type="button" data-variant="link" title={ticket.title} onclick={(event) => (event.stopPropagation(), open(ticket))}>
									{ticket.title}
								</button>
							</td>
							<td class="wide">
								{ticket.atlas_owner ? userName(ticket.atlas_owner) : (ticket.owner ?? 'Unassigned')}
							</td>
							<td title={formatDate(ticket.updated_at)}>{timeAgo(ticket.updated_at) || formatDate(ticket.updated_at)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if items.length < total}
			<button type="button" onclick={() => load(items.length)} disabled={loading}>
				{loading ? 'Loading…' : 'Load more'}
			</button>
		{/if}
	{/if}
</div>

<style>
	input[type='search'] {
		flex: 1;
		max-width: 36rem;
	}
	.table-card {
		padding: 0;
		overflow-x: auto;
	}
	table {
		table-layout: fixed;
		width: 100%;
	}
	th:first-child {
		width: 9rem;
	}
	th:last-child {
		width: 9rem;
	}
	.wide {
		width: 11rem;
	}
	.title button {
		display: block;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: left;
	}
	.clickable {
		cursor: pointer;
	}
	.block {
		display: block;
	}
	.state[data-state='success'] {
		color: var(--color-success, inherit);
	}
	.state[data-state='warning'] {
		color: var(--color-warning, inherit);
	}
	.state[data-state='info'] {
		color: var(--color-info, inherit);
	}
	@media (max-width: 40rem) {
		.wide {
			display: none;
		}
	}
</style>
