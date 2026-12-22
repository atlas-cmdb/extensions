<svelte:options customElement={{ tag: 'sbom-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { Button, DataGrid, EmptyState, Icon, SearchBox } from '@atlas-cmdb/ui/components';
	import { readSbom } from '../server/cyclonedx.js';
	import type { AssetView } from '../server/sbom.js';

	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	let view = $state<AssetView | null>(null);
	let failure = $state('');
	let busy = $state(false);
	let search = $state('');
	let picker = $state<HTMLInputElement>();
	const id = $derived(context?.asset.id);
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

{#snippet importButton()}
	<Button size="sm" variant={view?.imported ? undefined : 'primary'} loading={busy} onclick={() => picker?.click()}>
		<Icon icon="upload" margin="right" />{view?.imported ? 'Replace SBOM' : 'Import SBOM'}
	</Button>
{/snippet}

<input bind:this={picker} type="file" accept=".json,application/json" hidden onchange={upload} aria-label="CycloneDX file" />

<div class="atlas-stack">
	{#if failure}<p class="atlas-error" role="alert"><Icon icon="exclamation-triangle" margin="right" />{failure}</p>{/if}
	{#if !view}
		{#if !failure}<DataGrid label="Components" rows={null} columns={[{ id: 'name', header: 'Component' }, { id: 'version', header: 'Version' }]} />{/if}
	{:else if !view.imported && !view.entries.length}
		<div class="atlas-card">
			<EmptyState
				icon="box-seam"
				title="No SBOM yet"
				description={view.can_edit
					? 'Add a CycloneDX JSON file to see which libraries this application uses.'
					: 'The libraries this application uses appear here once an editor adds its SBOM.'}
				actions={view.can_edit ? importButton : undefined}
			/>
		</div>
	{:else}
		<div class="tools">
			{#if view.imported}
				<span class="atlas-muted"><Icon icon="box-seam" margin="right" />
					{[view.imported.application, view.imported.version].filter(Boolean).join(' ') || 'SBOM'}, imported
					{new Date(view.imported.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
					{view.imported.via === 'pipeline' ? 'by a pipeline' : ''}
				</span>
			{/if}
			<span class="space"></span>
			{#if view.can_edit}
				{#if view.imported}
					<Button size="sm" disabled={busy} onclick={remove}><Icon icon="trash" margin="right" />Remove</Button>
				{/if}
				{@render importButton()}
			{/if}
		</div>
		{#if view.entries.length}
			<SearchBox size="lg" aria-label="Search components" placeholder="Search {view.entries.length} {view.entries.length === 1 ? 'component' : 'components'}…" bind:value={search} />
			<DataGrid
				label="Components"
				rows={view.entries}
				rowKey={(entry) => `${entry.kind}|${entry.name}|${entry.version}`}
				{search}
				columns={[
					{ id: 'name', header: 'Component', sortable: true, grow: 3, wrap: true, list: 'title' },
					{ id: 'version', header: 'Version', sortable: true, list: 'meta' },
					{ id: 'kind', header: 'Kind', sortable: true, list: 'end' }
				]}
			/>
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
	p {
		margin: 0;
	}
</style>
