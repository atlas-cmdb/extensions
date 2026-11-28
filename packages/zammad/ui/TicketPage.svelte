<svelte:options customElement={{ tag: 'zammad-ticket-page' }} />

<script lang="ts">
	import type { AtlasContext, PageContext } from '@atlas-cmdb/ui';
	import ArticleBody from './ArticleBody.svelte';
	import OwnerMapper from './OwnerMapper.svelte';
	import {
		attachmentSize,
		failureMessage,
		formatDate,
		type LinkedAsset,
		type TicketView,
		type ZammadAtlasUser
	} from './types.js';

	/** `/x/zammad/tickets/<id>`: one ticket with its conversation and linked Atlas assets. */
	let { atlas, context }: { atlas?: AtlasContext; context?: PageContext } = $props();

	let ticket = $state<TicketView | null>(null);
	let failure = $state('');
	let mapped = $state<Record<string, ZammadAtlasUser>>({});
	let search = $state('');
	let found = $state<LinkedAsset[]>([]);
	let busy = $state(false);
	const canEdit = $derived(!!atlas?.user.permissions.includes('content:edit'));

	$effect(() => {
		const id = context?.params.id;
		if (!atlas || !id) return;
		atlas.api
			.call<TicketView>('ticket', { ticket_id: id })
			.then((result) => {
				ticket = result;
				const users: Record<string, ZammadAtlasUser> = {};
				if (result.owner && result.atlas_owner) users[result.owner] = result.atlas_owner;
				for (const article of result.articles)
					if (article.created_by && article.atlas_created_by) users[article.created_by] = article.atlas_created_by;
				mapped = users;
			})
			.catch((reason) => (failure = failureMessage(reason, 'Could not load the ticket.')));
	});

	function remap(owner: string, user: ZammadAtlasUser | undefined) {
		const next = { ...mapped };
		if (user) next[owner] = user;
		else delete next[owner];
		mapped = next;
	}

	async function findAssets() {
		if (!atlas || !search.trim()) return;
		try {
			found = await atlas.api.call<LinkedAsset[]>('find-assets', { text: search });
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not search assets.'), 'danger');
		}
	}

	async function change(asset: LinkedAsset, link: boolean) {
		if (!atlas || !ticket || busy) return;
		if (!link && !(await atlas.confirm(`Unlink ${asset.name} from this ticket?`))) return;
		busy = true;
		try {
			const result = await atlas.api.call<{ assets: LinkedAsset[] }>(link ? 'link-ticket' : 'unlink-ticket', {
				ticket_id: ticket.id,
				asset_id: asset.id
			});
			ticket = { ...ticket, assets: result.assets };
			found = [];
			search = '';
			atlas.toast(link ? 'Asset linked' : 'Asset unlinked', 'success');
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not change the link.'), 'danger');
		} finally {
			busy = false;
		}
	}
</script>

<div class="atlas-stack">
	<button type="button" data-variant="link" class="back" onclick={() => atlas?.navigate('x/zammad/tickets')}>← Tickets</button>

	{#if failure}
		<p class="atlas-error" role="alert">{failure}</p>
	{:else if !ticket}
		<p class="atlas-muted">Loading ticket…</p>
	{:else}
		<div class="atlas-row header">
			<div>
				<span class="atlas-muted atlas-small">TICKET #{ticket.number} · Live from Zammad</span>
				<h2>{ticket.title}</h2>
			</div>
			<a href={ticket.zammad_url} target="_blank" rel="noreferrer">Open in Zammad ↗</a>
		</div>

		<div class="grid">
			<section class="atlas-card">
				<h3>Overview</h3>
				<p><span class="atlas-badge">{ticket.state}</span> <span class="atlas-badge">{ticket.priority}</span></p>
				<p class="atlas-muted">Customer: {ticket.customer ?? 'Unknown customer'}</p>
				<p>Group: <strong>{ticket.group ?? 'No group'}</strong></p>
				{#if ticket.owner}
					<OwnerMapper
						{atlas}
						owner={ticket.owner}
						mappedUser={mapped[ticket.owner]}
						subtitle={`Zammad owner · ${ticket.owner}`}
						onchange={(user) => remap(ticket!.owner!, user)}
					/>
				{:else}
					<p class="atlas-muted">Unassigned</p>
				{/if}
			</section>
			<section class="atlas-card">
				<h3>Timeline</h3>
				<p><strong>Created</strong> · {formatDate(ticket.created_at)}</p>
				<p><strong>Last updated</strong> · {formatDate(ticket.updated_at)}</p>
			</section>
		</div>

		<section class="atlas-card">
			<h3>Linked Atlas assets</h3>
			{#if ticket.assets.length}
				<ul class="assets">
					{#each ticket.assets as asset (asset.id)}
						<li>
							<button type="button" data-variant="link" onclick={() => atlas?.openAsset(asset.id)}>{asset.name}</button>
							{#if canEdit && ticket.links_managed}
								<button type="button" data-size="sm" disabled={busy} onclick={() => change(asset, false)}>Unlink</button>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p class="atlas-muted">No Atlas asset is linked to this ticket.</p>
			{/if}
			{#if canEdit && ticket.links_managed}
				<form class="atlas-row link" onsubmit={(event) => (event.preventDefault(), findAssets())}>
					<input type="search" placeholder="Find an asset to link…" bind:value={search} />
					<button type="submit" data-size="sm">Search</button>
				</form>
				{#each found as asset (asset.id)}
					<div class="atlas-row">
						<span>{asset.name}</span>
						<button type="button" data-size="sm" data-variant="primary" disabled={busy} onclick={() => change(asset, true)}>Link</button>
					</div>
				{/each}
			{:else if !ticket.links_managed}
				<p class="atlas-muted atlas-small">
					Links come from the ticket’s i-doit references. Install the Atlas package in Zammad to link assets from here.
				</p>
			{/if}
		</section>

		<section class="atlas-stack">
			<h3>Conversation</h3>
			<span class="atlas-muted atlas-small">
				{ticket.articles.length} {ticket.articles.length === 1 ? 'article' : 'articles'} · oldest first
			</span>
			{#each ticket.articles as article, index (article.id)}
				<article class="atlas-card">
					<div class="atlas-row">
						{#if article.created_by}
							<OwnerMapper
								{atlas}
								owner={article.created_by}
								mappedUser={mapped[article.created_by]}
								subtitle={article.from ?? 'Zammad article author'}
								onchange={(user) => remap(article.created_by!, user)}
							/>
						{:else}
							<strong>{article.from ?? `Article ${index + 1}`}</strong>
						{/if}
						<span class="atlas-muted atlas-small">
							{#if article.internal}<span class="atlas-badge">Internal</span>{/if}
							{formatDate(article.created_at)}{article.to ? ` · to ${article.to}` : ''}
						</span>
					</div>
					{#if article.subject && article.subject !== ticket.title}
						<strong class="subject">{article.subject}</strong>
					{/if}
					<ArticleBody {atlas} body={article.body} contentType={article.content_type} ticketId={ticket.id} articleId={article.id} />
					{#if article.attachments.length}
						<div class="attachments">
							{#each article.attachments as attachment, i (attachment.id ?? i)}
								{#if attachment.id && atlas}
									<a
										href={atlas.api.fileUrl('attachment', {
											ticketId: ticket.id,
											articleId: article.id,
											attachmentId: attachment.id,
											filename: attachment.filename
										})}
										target="_blank"
										rel="noreferrer"
									>
										📎 {attachment.filename}
										<span class="atlas-muted">{attachmentSize(attachment.size)}</span>
									</a>
								{:else}
									<span>📎 {attachment.filename}</span>
								{/if}
							{/each}
						</div>
					{/if}
				</article>
			{:else}
				<div class="atlas-card atlas-muted">
					This ticket does not contain articles available to the configured Zammad account.
				</div>
			{/each}
		</section>
	{/if}
</div>

<style>
	h2,
	h3,
	p {
		margin: 0;
	}
	h2 {
		overflow-wrap: anywhere;
	}
	.back {
		align-self: flex-start;
	}
	.header {
		align-items: flex-start;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
		gap: var(--atlas-space-md);
	}
	section.atlas-card,
	article {
		display: grid;
		gap: var(--atlas-space-sm);
		min-width: 0;
	}
	.assets {
		display: grid;
		gap: var(--atlas-space-xs);
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.assets li {
		display: flex;
		align-items: center;
		gap: var(--atlas-space-sm);
	}
	.link {
		justify-content: flex-start;
	}
	.subject {
		overflow-wrap: anywhere;
	}
	.attachments {
		display: flex;
		flex-wrap: wrap;
		gap: var(--atlas-space-sm);
		padding-top: var(--atlas-space-sm);
		border-top: 1px solid var(--atlas-color-border);
	}
</style>
