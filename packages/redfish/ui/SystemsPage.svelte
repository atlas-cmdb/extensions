<svelte:options customElement={{ tag: 'redfish-systems-page' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import {
		failureMessage,
		type AddResult,
		type AssetMatch,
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
	let linking = $state<string | null>(null);
	let query = $state('');
	let matches = $state<AssetMatch[]>([]);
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
		linking = system.id;
		query = '';
		matches = [];
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	function search() {
		clearTimeout(timer);
		timer = setTimeout(async () => {
			if (!atlas) return;
			try {
				matches = await atlas.api.call<AssetMatch[]>('search-assets', { q: query });
			} catch (reason) {
				failure = failureMessage(reason, 'Could not search assets');
			}
		}, 250);
	}

	async function link(system: RedfishSystem, asset: AssetMatch) {
		await act(system.id, () => atlas!.api.call('link', { system_id: system.id, asset_id: asset.id }), 'Could not link');
		linking = null;
	}

	const unlink = (system: RedfishSystem) =>
		act(system.id, () => atlas!.api.call('unlink', { system_id: system.id }), 'Could not unlink');

	const when = (value: string | null) => (value ? new Date(value).toLocaleString() : '');
</script>

<div class="atlas-stack">
	{#if failure}
		<p class="atlas-error" role="alert">{failure}</p>
	{/if}

	{#if !current}
		<p class="atlas-muted">Loading…</p>
	{:else}
		{#if !current.configured}
			<div class="atlas-card atlas-muted">
				No credential is configured. Choose the BMC login in the Redfish settings of this organization
				before adding endpoints.
			</div>
		{/if}

		<section class="atlas-card atlas-stack">
			<h3>Endpoints</h3>
			{#if canManage}
				<form class="atlas-row" onsubmit={add}>
					<input
						placeholder="BMC host, e.g. 10.0.0.5 or bmc.example.com:8443"
						bind:value={endpoint}
						disabled={adding}
						aria-label="BMC endpoint"
					/>
					<button type="submit" data-variant="primary" disabled={adding || !endpoint.trim()}>
						{adding ? 'Discovering…' : 'Add endpoint'}
					</button>
				</form>
			{/if}
			{#if current.endpoints.length === 0}
				<p class="atlas-muted">No endpoints yet.</p>
			{:else}
				<table>
					<thead>
						<tr><th>Endpoint</th><th>Systems</th><th>Status</th><th></th></tr>
					</thead>
					<tbody>
						{#each current.endpoints as entry (entry.id)}
							<tr>
								<td>{entry.endpoint}</td>
								<td>{entry.systems}</td>
								<td>
									{#if entry.job_id}
										<span class="atlas-badge">Discovering…</span>
									{:else if entry.error}
										<span class="atlas-error atlas-small">{entry.error}</span>
									{:else}
										<span class="atlas-muted atlas-small">Synced {when(entry.synced_at)}</span>
									{/if}
								</td>
								<td class="actions">
									{#if canManage}
										<button
											type="button"
											data-size="sm"
											data-variant="danger"
											disabled={busy === entry.endpoint}
											onclick={() => remove(entry.endpoint)}>Remove</button
										>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</section>

		<section class="atlas-card atlas-stack table-card">
			<h3>Systems</h3>
			{#if current.systems.length === 0}
				<p class="atlas-muted">No systems discovered yet.</p>
			{:else}
				<table>
					<thead>
						<tr>
							<th>Name</th><th>Model</th><th>Serial</th><th>Endpoint</th><th>Health</th><th>Power</th><th>Asset</th>
						</tr>
					</thead>
					<tbody>
						{#each current.systems as system (system.id)}
							<tr>
								<td>{system.name ?? system.system_path}</td>
								<td>{[system.manufacturer, system.model].filter(Boolean).join(' ')}</td>
								<td>{system.serial ?? ''}</td>
								<td class="atlas-muted">{system.endpoint}</td>
								<td>{system.health ?? ''}</td>
								<td>{system.power_state ?? ''}</td>
								<td>
									{#if system.asset_id}
										<div class="links">
											<button type="button" data-variant="link" onclick={() => atlas?.openAsset(system.asset_id!)}>
												{system.asset_name ?? system.asset_id}
											</button>
											{#if canEdit}
												<button
													type="button"
													data-size="sm"
													disabled={busy === system.id}
													onclick={() => unlink(system)}>Unlink</button
												>
											{/if}
										</div>
									{:else if linking === system.id}
										<div class="atlas-stack search">
											<input
												placeholder="Search assets"
												aria-label="Search assets"
												bind:value={query}
												oninput={search}
											/>
											{#each matches as asset (asset.id)}
												<button
													type="button"
													data-variant="link"
													disabled={busy === system.id}
													onclick={() => link(system, asset)}
												>
													{asset.name}
												</button>
											{/each}
											<button type="button" data-size="sm" onclick={() => (linking = null)}>Cancel</button>
										</div>
									{:else if canEdit}
										<button type="button" data-size="sm" onclick={() => startLink(system)}>Link to asset</button>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</section>
	{/if}
</div>

<style>
	h3,
	p {
		margin: 0;
	}

	form input {
		flex: 1;
	}

	.table-card {
		overflow-x: auto;
	}

	.actions {
		text-align: right;
	}

	.links {
		display: flex;
		gap: var(--atlas-space-sm);
		align-items: center;
	}

	.search {
		gap: var(--atlas-space-xs);
		align-items: flex-start;
		min-width: 14rem;
	}
</style>
