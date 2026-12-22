<svelte:options customElement={{ tag: 'sbom-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { readSbom } from '../server/cyclonedx.js';
	import type { AssetView } from '../server/sbom.js';

	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const SHOWN = 200;
	let view = $state<AssetView | null>(null);
	let failure = $state('');
	let busy = $state(false);
	let search = $state('');
	let picker = $state<HTMLInputElement>();
	const id = $derived(context?.asset.id);
	const shown = $derived(
		(view?.entries ?? []).filter(({ name, version }) =>
			`${name} ${version}`.toLowerCase().includes(search.trim().toLowerCase())
		)
	);
	const reasonOf = (reason: unknown, fallback: string) =>
		reason instanceof Error && reason.message ? reason.message : fallback;

	async function load() {
		view = await atlas!.api.call<AssetView>('asset', { asset_id: id });
		count($host(), view.entries.length);
	}
	$effect(() => {
		if (atlas && id) load().catch((reason) => (failure = reasonOf(reason, 'The components could not be loaded.')));
	});

	async function act(run: () => Promise<unknown>, fallback: string) {
		busy = true;
		failure = '';
		try {
			await run();
			await load();
		} catch (reason) {
			failure = reasonOf(reason, fallback);
		} finally {
			busy = false;
		}
	}

	async function upload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		await act(async () => {
			let document: unknown;
			try {
				document = JSON.parse(await file.text());
			} catch {
				throw new Error(`${file.name} is not a JSON file. Export the SBOM as CycloneDX JSON.`);
			}
			const { entries, application, version } = readSbom(document);
			const { count } = await atlas!.api.call<{ count: number }>('save', {
				asset_id: id,
				application,
				version,
				entries: entries.map((entry) => [entry.kind ?? '', entry.name, entry.version])
			});
			atlas!.toast(`${count} ${count === 1 ? 'component' : 'components'} imported`, 'success');
		}, 'The SBOM could not be imported.');
	}

	async function remove() {
		if (!(await atlas!.confirm(`Remove the components of ${context!.asset.name}?`))) return;
		await act(() => atlas!.api.call('remove', { asset_id: id }), 'The components could not be removed.');
	}
</script>

<div class="atlas-stack">
	{#if failure}<p class="atlas-error" role="alert">{failure}</p>{/if}
	{#if !view}
		{#if !failure}<p class="atlas-muted">Loading…</p>{/if}
	{:else}
		<div class="tools">
			{#if view.imported}
				<span class="atlas-muted">
					{[view.imported.application, view.imported.version].filter(Boolean).join(' ') || 'SBOM'}, imported
					{new Date(view.imported.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
					{view.imported.via === 'pipeline' ? 'by a pipeline' : ''}
				</span>
			{:else}
				<span class="atlas-muted">No SBOM yet. Add a CycloneDX JSON file to see which libraries this application uses.</span>
			{/if}
			<span class="space"></span>
			{#if view.can_edit}
				{#if view.imported}<button type="button" disabled={busy} onclick={remove}>Remove</button>{/if}
				<button type="button" data-variant={view.imported ? undefined : 'primary'} disabled={busy} onclick={() => picker?.click()}>
					{busy ? 'Working…' : view.imported ? 'Replace SBOM' : 'Import SBOM'}
				</button>
				<input bind:this={picker} type="file" accept=".json,application/json" hidden onchange={upload} aria-label="CycloneDX file" />
			{/if}
		</div>
		{#if view.entries.length}
			<input type="search" aria-label="Search components" placeholder="Search {view.entries.length} components" bind:value={search} />
			<div class="atlas-card table-card">
				<table>
					<thead><tr><th>Component</th><th>Version</th><th>Kind</th></tr></thead>
					<tbody>
						{#each shown.slice(0, SHOWN) as entry (`${entry.kind}|${entry.name}|${entry.version}`)}
							<tr><td>{entry.name}</td><td>{entry.version || '–'}</td><td>{entry.kind ?? '–'}</td></tr>
						{:else}
							<tr><td colspan="3" class="atlas-muted">Nothing matches.</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if shown.length > SHOWN}
				<p class="atlas-muted atlas-small">The first {SHOWN} of {shown.length} are listed. Search to find the others.</p>
			{/if}
		{/if}
	{/if}
</div>

<style>
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-sm);
	}
	.space {
		flex: 1;
	}
	.table-card {
		padding: 0;
		overflow-x: auto;
	}
	td {
		overflow-wrap: anywhere;
	}
	p {
		margin: 0;
	}
</style>
