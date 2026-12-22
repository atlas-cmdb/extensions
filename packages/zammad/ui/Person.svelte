<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ZammadAtlasUser } from './types.js';
	import { userName } from './types.js';

	/** A person with their picture or initials, a second line, and room for an action. */
	let {
		name,
		user,
		subtitle,
		children
	}: { name: string; user?: ZammadAtlasUser; subtitle?: string; children?: Snippet } = $props();

	const shown = $derived(user ? userName(user) : name);
	const initials = $derived(
		shown
			.split(/[\s.@_-]+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0]!.toUpperCase())
			.join('')
	);
	let broken = $state(false);
</script>

<span class="person">
	<span class="picture" aria-hidden="true">
		{#if user?.profile_picture && !broken}
			<img src={user.profile_picture} alt="" referrerpolicy="no-referrer" onerror={() => (broken = true)} />
		{:else}
			{initials}
		{/if}
	</span>
	<span class="text">
		<span class="line"><strong>{shown}</strong>{@render children?.()}</span>
		{#if subtitle && subtitle !== shown}<span class="atlas-muted atlas-small">{subtitle}</span>{/if}
	</span>
</span>

<style>
	.person {
		display: inline-flex;
		align-items: center;
		gap: 0.65rem;
		min-width: 0;
	}
	.picture {
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 2.1rem;
		height: 2.1rem;
		overflow: hidden;
		border-radius: 50%;
		background: color-mix(in srgb, var(--atlas-color-primary) 18%, transparent);
		color: color-mix(in srgb, var(--atlas-color-primary) 75%, var(--atlas-color-text));
		font-size: 0.75rem;
		font-weight: 600;
	}
	.picture img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	.line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 var(--atlas-space-sm);
	}
	strong {
		font-weight: 600;
	}
</style>
