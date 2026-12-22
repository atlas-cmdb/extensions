<svelte:options customElement={{ tag: 'zammad-ticket-page' }} />

<script lang="ts">
	import type { AtlasContext, PageContext } from '@atlas-cmdb/ui';
	import { Button, Card, EmptyState, Icon, StatusBadge } from '@atlas-cmdb/ui/components';
	import ArticleBody from './ArticleBody.svelte';
	import Finder from './Finder.svelte';
	import OwnerMapper from './OwnerMapper.svelte';
	import Person from './Person.svelte';
	import {
		attachmentSize,
		failureMessage,
		formatDate,
		priorityName,
		stateVariant,
		timeAgo,
		type LinkedAsset,
		type TicketView,
		type ZammadAtlasUser
	} from './types.js';

	/** `/x/zammad/tickets/<id>`: one ticket with its conversation and linked Atlas assets. */
	let { atlas, context }: { atlas?: AtlasContext; context?: PageContext } = $props();

	let ticket = $state<TicketView | null>(null);
	let failure = $state('');
	let mapped = $state<Record<string, ZammadAtlasUser>>({});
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

	const findAssets = (text: string) => atlas!.api.call<LinkedAsset[]>('find-assets', { text });

	async function change(asset: LinkedAsset, link: boolean) {
		if (!atlas || !ticket || busy) return false;
		if (!link && !(await atlas.confirm(`Unlink ${asset.name} from this ticket?`))) return false;
		busy = true;
		try {
			const result = await atlas.api.call<{ assets: LinkedAsset[] }>(link ? 'link-ticket' : 'unlink-ticket', {
				ticket_id: ticket.id,
				asset_id: asset.id
			});
			ticket = { ...ticket, assets: result.assets };
			atlas.toast(link ? 'Asset linked' : 'Asset unlinked', 'success');
			return true;
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not change the link.'), 'danger');
			return false;
		} finally {
			busy = false;
		}
	}
</script>

{#snippet unlinkButton(asset: LinkedAsset)}
	<Button
		size="sm"
		transparent
		title="Unlink {asset.name}"
		aria-label="Unlink {asset.name}"
		disabled={busy}
		onclick={() => change(asset, false)}><Icon icon="x-lg" /></Button
	>
{/snippet}

<div class="atlas-stack">
	<div class="top">
		<Button size="sm" transparent onclick={() => atlas?.navigate('x/zammad/tickets')}>
			<Icon icon="arrow-left" margin="right" />Tickets
		</Button>
		{#if ticket}
			<Button size="sm" href={ticket.zammad_url} target="_blank" rel="noreferrer">
				Open in Zammad<Icon icon="box-arrow-up-right" margin="left" />
			</Button>
		{/if}
	</div>

	{#if failure}
		<Card>
			<EmptyState icon="exclamation-triangle" title="Could not load the ticket" description={failure} />
		</Card>
	{:else if !ticket}
		<p class="atlas-muted loading" role="status"><Icon icon="arrow-repeat" spin margin="right" />Loading ticket…</p>
	{:else}
		<header>
			<h2>{ticket.title}</h2>
			<div class="badges">
				<StatusBadge label={ticket.state} variant={stateVariant(ticket.state)} dot />
				<StatusBadge label="{priorityName(ticket.priority)} priority" />
				<span class="atlas-muted">#{ticket.number}</span>
			</div>
		</header>

		<div class="columns">
			<section class="atlas-stack" aria-label="Conversation">
				{#each ticket.articles as article, index (article.id)}
					<article class="atlas-card" class:internal={article.internal}>
						<div class="meta">
							<div class="author">
								{#if article.created_by}
									<OwnerMapper
										{atlas}
										owner={article.created_by}
										mappedUser={mapped[article.created_by]}
										subtitle={article.from ?? 'Zammad user'}
										onchange={(user) => remap(article.created_by!, user)}
									/>
								{:else}
									<Person name={article.from ?? `Article ${index + 1}`} />
								{/if}
							</div>
							<span class="when atlas-muted atlas-small">
								{#if article.internal}<StatusBadge size="xs" icon="lock" label="Internal" variant="warning" />{/if}
								<span title={formatDate(article.created_at)}>{timeAgo(article.created_at) || formatDate(article.created_at)}</span>
							</span>
						</div>
						{#if article.to}<span class="atlas-muted atlas-small">To {article.to}</span>{/if}
						{#if article.subject && article.subject !== ticket.title}
							<strong class="subject">{article.subject}</strong>
						{/if}
						<ArticleBody {atlas} body={article.body} contentType={article.content_type} ticketId={ticket.id} articleId={article.id} />
						{#if article.attachments.length}
							<div class="attachments">
								{#each article.attachments as attachment, i (attachment.id ?? i)}
									{#if attachment.id && atlas}
										<Button
											size="sm"
											href={atlas.api.fileUrl('attachment', {
												ticketId: ticket.id,
												articleId: article.id,
												attachmentId: attachment.id,
												filename: attachment.filename
											})}
											target="_blank"
											rel="noreferrer"
										>
											<Icon icon="paperclip" margin="right" />{attachment.filename}
											<span class="atlas-muted size">{attachmentSize(attachment.size)}</span>
										</Button>
									{:else}
										<span class="atlas-muted"><Icon icon="paperclip" margin="right" />{attachment.filename}</span>
									{/if}
								{/each}
							</div>
						{/if}
					</article>
				{:else}
					<Card>
						<EmptyState
							icon="chat-left-text"
							title="No messages"
							description="The connected Zammad account cannot see any messages in this ticket."
						/>
					</Card>
				{/each}
			</section>

			<aside class="atlas-stack">
				<Card title="Details" size="sm">
					<dl>
						<dt>Owner</dt>
						<dd>
							{#if ticket.owner && ticket.owner !== '-'}
								<OwnerMapper
									{atlas}
									owner={ticket.owner}
									mappedUser={mapped[ticket.owner]}
									onchange={(user) => remap(ticket!.owner!, user)}
								/>
							{:else}
								<span class="atlas-muted">Unassigned</span>
							{/if}
						</dd>
						<dt>Customer</dt>
						<dd>{ticket.customer ?? 'Unknown'}</dd>
						<dt>Group</dt>
						<dd>{ticket.group ?? 'No group'}</dd>
						<dt>Created</dt>
						<dd>{formatDate(ticket.created_at)}</dd>
						<dt>Last updated</dt>
						<dd>{formatDate(ticket.updated_at)}</dd>
					</dl>
				</Card>

				<Card title="Linked assets" size="sm">
					<div class="linked">
						{#if ticket.assets.length}
							<ul>
								{#each ticket.assets as asset (asset.id)}
									<li>
										<button type="button" data-variant="link" onclick={() => atlas?.openAsset(asset.id)}>{asset.name}</button>
										{#if canEdit && ticket.links_managed}{@render unlinkButton(asset)}{/if}
									</li>
								{/each}
							</ul>
						{:else}
							<span class="atlas-muted">No assets linked yet.</span>
						{/if}
						{#if !ticket.links_managed}
							<span class="atlas-muted atlas-small">Install the Atlas package in Zammad to link assets to tickets.</span>
						{:else if canEdit}
							<Finder
								placeholder="Find an asset to link…"
								nothing="No asset found"
								disabled={busy}
								find={findAssets}
								name={(asset) => asset.name}
								onlink={(asset) => change(asset, true)}
							/>
						{/if}
					</div>
				</Card>
			</aside>
		</div>
	{/if}
</div>

<style>
	h2,
	p,
	dl,
	dd,
	ul {
		margin: 0;
	}
	h2 {
		font-size: 1.35rem;
		overflow-wrap: anywhere;
	}
	header {
		display: grid;
		gap: var(--atlas-space-sm);
	}
	.top,
	.badges,
	.meta,
	.when,
	.attachments {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-sm);
	}
	.top {
		justify-content: space-between;
	}
	.loading {
		padding: var(--atlas-space-xl);
		text-align: center;
	}
	.columns {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-items: start;
		gap: var(--atlas-space-md);
	}
	/* the element's own width counts: Atlas' sidebar can be open or closed */
	.atlas-stack {
		container-type: inline-size;
	}
	@container (min-width: 52rem) {
		.columns {
			grid-template-columns: minmax(0, 1fr) 19rem;
		}
	}
	article {
		display: grid;
		gap: var(--atlas-space-sm);
		min-width: 0;
	}
	.internal {
		border-style: dashed;
		border-color: color-mix(in srgb, var(--color-warning) 55%, transparent);
	}
	.meta {
		align-items: flex-start;
		justify-content: space-between;
	}
	.author {
		flex: 1 1 14rem;
		min-width: 0;
	}
	.when {
		padding-top: 0.2rem;
	}
	.subject {
		overflow-wrap: anywhere;
	}
	.attachments {
		padding-top: var(--atlas-space-sm);
		border-top: 1px solid var(--atlas-color-border);
	}
	.size {
		margin-left: var(--atlas-space-xs);
	}
	dt {
		color: var(--atlas-color-text-muted);
		font-size: var(--atlas-font-size-sm);
	}
	dd {
		overflow-wrap: anywhere;
	}
	dd:not(:last-child) {
		margin-bottom: 0.7rem;
	}
	.linked {
		display: grid;
		gap: var(--atlas-space-sm);
	}
	ul {
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--atlas-space-sm);
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
