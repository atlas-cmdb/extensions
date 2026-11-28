<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { sanitizeArticleHtml } from './sanitize.js';
	import { inlineAttachmentId } from './types.js';

	/** An article's body: sanitised HTML, with inline Zammad attachments served by `attachment`. */
	let {
		atlas,
		body,
		contentType,
		ticketId,
		articleId
	}: {
		atlas?: AtlasContext;
		body: string;
		contentType: string;
		ticketId: number;
		articleId: number;
	} = $props();

	const html = $derived(contentType.toLowerCase().includes('html'));
	const sanitized = $derived(
		html
			? sanitizeArticleHtml(body, (value) => {
					const attachmentId = inlineAttachmentId(value, ticketId, articleId);
					return attachmentId && atlas
						? atlas.api.fileUrl('attachment', { ticketId, articleId, attachmentId }, { inline: true })
						: null;
				})
			: ''
	);
</script>

{#if html}
	<div class="article-body">{@html sanitized}</div>
{:else}
	<pre class="article-body plain">{body}</pre>
{/if}

<style>
	.article-body {
		min-width: 0;
		max-width: 100%;
		overflow-x: auto;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	.plain {
		margin: 0;
		padding: 0;
		background: none;
		white-space: pre-wrap;
		font: inherit;
	}
	.article-body :global(img) {
		max-width: 100%;
		height: auto;
	}
	.article-body :global(h1) {
		font-size: 1.35rem;
	}
	.article-body :global(h2) {
		font-size: 1.15rem;
	}
	.article-body :global(h3) {
		font-size: 1rem;
	}
	.article-body :global(pre) {
		max-width: 100%;
		overflow-x: auto;
		white-space: pre-wrap;
		word-break: break-word;
	}
	.article-body :global(table) {
		display: block;
		max-width: 100%;
		overflow-x: auto;
	}
	.article-body :global(> :first-child) {
		margin-top: 0;
	}
	.article-body :global(> :last-child) {
		margin-bottom: 0;
	}
	.article-body :global(p),
	.article-body :global(div) {
		margin: 0 0 0.6em;
	}
	.article-body :global(br + br) {
		display: none;
	}
</style>
