<script lang="ts" generics="T extends { id: string | number }">
	import { Button, Icon, SearchBox } from '@atlas-cmdb/ui/components';
	import { failureMessage } from './types.js';

	/** Searches while typing and links one of the results. */
	let {
		placeholder,
		nothing,
		disabled = false,
		find,
		name,
		onlink
	}: {
		placeholder: string;
		/** shown when a search has no results */
		nothing: string;
		disabled?: boolean;
		find: (text: string) => Promise<T[]>;
		name: (item: T) => string;
		/** resolves to whether it was linked */
		onlink: (item: T) => Promise<boolean>;
	} = $props();

	let text = $state('');
	let found = $state<T[] | null>(null);
	let busy = $state(false);
	let failure = $state('');
	let timer: ReturnType<typeof setTimeout> | undefined;
	let asked = 0;
	$effect(() => () => clearTimeout(timer));

	function reset() {
		clearTimeout(timer);
		asked++;
		text = '';
		found = null;
		failure = '';
		busy = false;
	}

	function search() {
		const query = text.trim();
		if (query.length < 2) {
			const typed = text;
			reset();
			text = typed;
			return;
		}
		clearTimeout(timer);
		const turn = ++asked;
		timer = setTimeout(async () => {
			busy = true;
			failure = '';
			try {
				const result = await find(query);
				if (turn === asked) found = result;
			} catch (reason) {
				if (turn === asked) failure = failureMessage(reason, 'The search failed.');
			} finally {
				if (turn === asked) busy = false;
			}
		}, 300);
	}

	async function link(item: T) {
		if (await onlink(item)) reset();
	}
</script>

<div class="finder">
	<SearchBox --max-width="none" bind:value={text} oninput={search} {placeholder} aria-label={placeholder} />
	{#if failure}
		<p class="atlas-error atlas-small" role="alert">{failure}</p>
	{:else if busy && !found}
		<p class="atlas-muted atlas-small" role="status"><Icon icon="arrow-repeat" spin margin="right" />Searching…</p>
	{:else if found && !found.length}
		<p class="atlas-muted atlas-small" role="status">{nothing}</p>
	{:else if found}
		<ul>
			{#each found as item (item.id)}
				<li>
					<span>{name(item)}</span>
					<Button size="sm" {disabled} aria-label="Link {name(item)}" onclick={() => link(item)}>
						<Icon icon="link-45deg" margin="right" />Link
					</Button>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.finder {
		display: grid;
		gap: var(--atlas-space-sm);
		min-width: 0;
	}
	p,
	ul {
		margin: 0;
	}
	ul {
		display: grid;
		gap: var(--atlas-space-xs);
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--atlas-space-sm);
		min-width: 0;
	}
	li span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
