<svelte:options customElement={{ tag: 'redfish-systems-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, Card, DataGrid, EmptyState, Icon, Modal, SearchBox, StatusBadge, type DataGridColumn } from '@atlas-cmdb/ui/components';
	import {
		failureMessage,
		formatDate,
		healthVariant,
		type AddResult,
		type AssetMatch,
		type RedfishEndpoint,
		type RedfishSystem,
		type SystemsView
	} from './types.js';

	/**
	 * BMC endpoints and the systems discovered behind them, at `/x/redfish/systems`. `data` is the
	 * result of the page's `load` function (`systems`); every change reloads it.
	 */
	let { atlas, data }: { atlas?: AtlasContext; data?: SystemsView } = $props();

	let fresh = $state<SystemsView | null>(null);
	let failure = $state('');
	let endpoint = $state('');
	let adding = $state(false);
	let busy = $state('');
	let search = $state('');
	// the dialog that links a system to an asset
	let linking = $state<RedfishSystem | null>(null);
	let linkOpen = $state(false);
	let linkFailure = $state('');
	let query = $state('');
	/** null until something was searched */
	let matches = $state<AssetMatch[] | null>(null);
	const current = $derived(fresh ?? data ?? null);
	const canManage = $derived(!!atlas?.user.permissions.includes('organization:manage'));
	const canEdit = $derived(!!atlas?.user.permissions.includes('content:edit'));

	// discoveries this page is waiting for; stops when the element goes away
	const following = new Set<string>();
	let alive = true;
	$effect(() => () => (alive = false));
	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	async function reload() {
		if (!atlas) return;
		try {
			fresh = await atlas.api.call<SystemsView>('systems');
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load the systems');
		}
	}

	const found = (result: AddResult) =>
		atlas?.toast(`${result.endpoint}: ${result.systems} ${result.systems === 1 ? 'system' : 'systems'} found`, 'success');

	/** Poll a discovery that outlasted the add call until the agent is done with it. */
	async function follow(name: string) {
		if (!atlas || following.has(name)) return;
		following.add(name);
		try {
			for (let attempt = 0; alive && attempt < 200; attempt++) {
				await sleep(3000);
				const result = await atlas.api.call<AddResult>('discovery-status', { endpoint: name });
				if (!result.queued) {
					found(result);
					break;
				}
			}
		} catch (reason) {
			failure = failureMessage(reason, `Could not discover ${name}`);
		} finally {
			following.delete(name);
			if (alive) await reload();
		}
	}

	$effect(() => {
		if (!canManage) return;
		for (const entry of current?.endpoints ?? []) if (entry.job_id) void follow(entry.endpoint);
	});

	async function add(event: SubmitEvent) {
		event.preventDefault();
		if (!atlas || !endpoint.trim()) return;
		adding = true;
		failure = '';
		try {
			const result = await atlas.api.call<AddResult>('add-endpoint', { endpoint: endpoint.trim() });
			endpoint = '';
			if (result.queued) atlas.toast(`Discovering ${result.endpoint}; the agent is still working on it`, 'info');
			else found(result);
			await reload();
		} catch (reason) {
			failure = failureMessage(reason, 'Could not add the endpoint');
		} finally {
			adding = false;
		}
	}

	async function act(key: string, run: () => Promise<unknown>, fallback: string) {
		busy = key;
		failure = '';
		try {
			await run();
			await reload();
		} catch (reason) {
			failure = failureMessage(reason, fallback);
		} finally {
			busy = '';
		}
	}

	async function remove(name: string) {
		if (!atlas || !(await atlas.confirm(`Remove ${name} and the systems discovered behind it?`))) return;
		await act(name, () => atlas!.api.call('remove-endpoint', { endpoint: name }), 'Could not remove the endpoint');
	}

	function startLink(system: RedfishSystem) {
		clearTimeout(timer);
		asked++;
		linking = system;
		linkFailure = '';
		query = '';
		matches = null;
		linkOpen = true;
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	let asked = 0;
	function findAssets() {
		clearTimeout(timer);
		const turn = ++asked;
		if (!query.trim()) {
			matches = null;
			return;
		}
		timer = setTimeout(async () => {
			if (!atlas) return;
			try {
				const result = await atlas.api.call<AssetMatch[]>('search-assets', { q: query });
				if (turn !== asked) return;
				matches = result;
				linkFailure = '';
			} catch (reason) {
				if (turn === asked) linkFailure = failureMessage(reason, 'Could not search assets');
			}
		}, 250);
	}

	async function link(asset: AssetMatch) {
		const system = linking;
		if (!atlas || !system) return;
		busy = system.id;
		linkFailure = '';
		try {
			await atlas.api.call('link', { system_id: system.id, asset_id: asset.id });
			linkOpen = false;
			await reload();
		} catch (reason) {
			linkFailure = failureMessage(reason, 'Could not link the asset');
		} finally {
			busy = '';
		}
	}

	const unlink = (system: RedfishSystem) =>
		act(system.id, () => atlas!.api.call('unlink', { system_id: system.id }), 'Could not unlink');

	const endpointColumns: DataGridColumn<RedfishEndpoint>[] = [
		{ id: 'endpoint', header: 'Endpoint', sortable: true, minWidth: 160, list: 'title' },
		{ id: 'systems', header: 'Systems', sortable: true, width: 100, align: 'end' },
		{ id: 'status', header: 'Status', cell: endpointStatus, grow: 2, minWidth: 180, wrap: true, list: 'meta' },
		{ id: 'actions', header: '', cell: endpointActions, width: 70, align: 'end', list: 'status' }
	];
	const systemColumns: DataGridColumn<RedfishSystem>[] = [
		{ id: 'name', header: 'Name', value: (system) => system.name ?? system.system_path, sortable: true, list: 'title' },
		{ id: 'model', header: 'Model', value: (system) => [system.manufacturer, system.model].filter(Boolean).join(' '), sortable: true, grow: 2, list: 'meta' },
		{ id: 'serial', header: 'Serial', sortable: true, hideBelow: 1000, minWidth: 110 },
		{ id: 'endpoint', header: 'Endpoint', sortable: true, muted: true, hideBelow: 850 },
		{ id: 'health', header: 'Health', cell: health, sortable: true, width: 115, list: 'status' },
		{ id: 'power_state', header: 'Power', sortable: true, width: 90, hideBelow: 650 },
		{ id: 'asset', header: 'Asset', value: (system) => system.asset_name, cell: assetLink, sortable: true, minWidth: 180, list: 'end' }
	];
</script>

{#snippet endpointStatus(entry: RedfishEndpoint)}
	{#if entry.job_id}
		<StatusBadge label="Discovering…" variant="info" dot />
	{:else if entry.error}
		<StatusBadge label="Failed" variant="danger" dot />
		<span class="atlas-muted atlas-small">{entry.error}</span>
	{:else}
		<span class="atlas-muted">{entry.synced_at ? `Synced ${formatDate(entry.synced_at)}` : 'Not synced yet'}</span>
	{/if}
{/snippet}

{#snippet endpointActions(entry: RedfishEndpoint)}
	{#if canManage}
		<Button
			size="sm"
			transparent
			title="Remove {entry.endpoint}"
			aria-label="Remove {entry.endpoint}"
			loading={busy === entry.endpoint}
			onclick={() => remove(entry.endpoint)}><Icon icon="trash" /></Button
		>
	{/if}
{/snippet}

{#snippet health(system: RedfishSystem)}
	{#if system.health}<StatusBadge label={system.health} variant={healthVariant(system.health)} dot />{/if}
{/snippet}

{#snippet assetLink(system: RedfishSystem)}
	{#if system.asset_id}
		<button type="button" class="asset" data-variant="link" onclick={() => atlas?.openAsset(system.asset_id!)}>
			{system.asset_name ?? system.asset_id}
		</button>
		{#if canEdit}
			<Button
				size="sm"
				transparent
				title="Unlink {system.asset_name ?? 'the asset'}"
				aria-label="Unlink {system.asset_name ?? 'the asset'}"
				loading={busy === system.id}
				onclick={() => unlink(system)}><Icon icon="x-lg" /></Button
			>
		{/if}
	{:else if canEdit}
		<Button size="sm" onclick={() => startLink(system)}><Icon icon="link-45deg" margin="right" />Link asset</Button>
	{/if}
{/snippet}

{#snippet noEndpoints()}
	<EmptyState
		icon="hdd-network"
		title="No endpoints yet"
		description="Add the management address (BMC) of a server to discover it."
		compact
	/>
{/snippet}

{#snippet noSystems()}
	<EmptyState icon="hdd-rack" title="No systems yet" description="Servers found behind your endpoints appear here." compact />
{/snippet}

<div class="atlas-stack">
	{#if failure}
		<p class="atlas-error" role="alert"><Icon icon="exclamation-triangle" margin="right" />{failure}</p>
	{/if}

	{#if current && !current.configured}
		<Card variant="warning" size="sm">
			<Icon icon="key" margin="right" />No login is set. Choose the BMC credential in the settings of this extension before
			adding endpoints.
		</Card>
	{/if}

	<Card title="Systems" description="Servers found behind your endpoints, and the assets they belong to">
		<div class="atlas-stack">
			{#if current?.systems.length}
				<SearchBox size="lg" bind:value={search} placeholder="Search systems…" aria-label="Search systems" />
			{/if}
			<DataGrid plain label="Systems" columns={systemColumns} rows={current?.systems} {search} empty={noSystems} />
		</div>
	</Card>

	<Card title="Endpoints" description="The management addresses (BMC) Atlas reads">
		<div class="atlas-stack">
			{#if canManage}
				<form onsubmit={add}>
					<input
						placeholder="10.0.0.5 or bmc.example.com:8443"
						bind:value={endpoint}
						disabled={adding}
						aria-label="BMC endpoint"
					/>
					<Button type="submit" variant="primary" loading={adding} disabled={!endpoint.trim()}>
						{adding ? 'Discovering…' : 'Add endpoint'}
					</Button>
				</form>
			{/if}
			<DataGrid plain label="Endpoints" columns={endpointColumns} rows={current?.endpoints} empty={noEndpoints} />
		</div>
	</Card>
</div>

<Modal
	bind:show={linkOpen}
	title="Link asset"
	description={linking ? `The asset that ${linking.name ?? linking.system_path} belongs to` : undefined}
	style="--width: 480px"
>
	<div class="atlas-stack picker">
		<SearchBox size="lg" bind:value={query} oninput={findAssets} placeholder="Search assets…" aria-label="Search assets" />
		{#if linkFailure}
			<p class="atlas-error" role="alert">{linkFailure}</p>
		{:else if matches?.length}
			<ul>
				{#each matches as asset (asset.id)}
					<li>
						<button type="button" disabled={!!busy} onclick={() => link(asset)}>
							<span class="name">{asset.name}</span>
							{#if asset.description}<span class="atlas-muted atlas-small">{asset.description}</span>{/if}
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<EmptyState
				icon={matches ? 'search' : 'link-45deg'}
				title={matches ? 'No asset found' : undefined}
				description={matches ? 'Try another part of the name.' : 'Type part of the name of the asset.'}
				compact
			/>
		{/if}
	</div>
</Modal>

<style>
	p,
	ul {
		margin: 0;
	}

	form {
		display: flex;
		flex-wrap: wrap;
		gap: var(--atlas-space-sm);
	}

	form input {
		flex: 1 1 14rem;
		width: auto;
	}

	.asset {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.picker {
		min-height: 16rem;
	}

	ul {
		padding: 0;
		list-style: none;
	}

	li button {
		flex-direction: column;
		align-items: flex-start;
		width: 100%;
		border: 0;
		background: none;
		text-align: start;
	}

	.name {
		font-weight: 500;
	}
</style>
