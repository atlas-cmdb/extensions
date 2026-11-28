<svelte:options customElement={{ tag: 'redfish-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { failureMessage, type AssetSystems } from './types.js';

	/**
	 * The Redfish system linked to this asset with its live readings. Readings come from the
	 * server part's 30 s cache, so polling every 10 s costs the BMC nothing extra.
	 */
	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const host = $host();
	let result = $state<AssetSystems | null>(null);
	let failure = $state('');

	$effect(() => {
		const assetId = context?.asset.id;
		if (!atlas || !assetId) return;
		const api = atlas.api;
		let stopped = false;
		const load = async () => {
			try {
				const next = await api.call<AssetSystems>('system-for-asset', { asset_id: assetId });
				if (stopped) return;
				result = next;
				failure = '';
				count(host, next.systems.length);
			} catch (reason) {
				if (!stopped) failure = failureMessage(reason, 'Could not load the readings');
			}
		};
		void load();
		const timer = setInterval(load, 10_000);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	});

	const readingsOf = (id: string) => result?.readings.filter((reading) => reading.item_id === id) ?? [];
	const format = (value: unknown, unit?: string) => `${value ?? '–'}${unit ? ` ${unit}` : ''}`;
</script>

<div class="atlas-stack">
	{#if failure}
		<p class="atlas-error" role="alert">{failure}</p>
	{/if}

	{#if !result}
		<p class="atlas-muted">Loading…</p>
	{:else if result.systems.length === 0}
		<div class="atlas-card atlas-muted">
			No Redfish system is linked to this asset. Link one on the
			<button type="button" data-variant="link" onclick={() => atlas?.navigate('x/redfish/systems')}>Redfish page</button>.
		</div>
	{:else}
		{#each result.systems as system (system.id)}
			<section class="atlas-card atlas-stack">
				<div class="atlas-row">
					<h3>{system.name ?? system.system_path}</h3>
					<span class="atlas-muted atlas-small">{system.endpoint}</span>
				</div>
				<dl>
					<dt>Model</dt>
					<dd>{[system.manufacturer, system.model].filter(Boolean).join(' ') || '–'}</dd>
					<dt>Serial</dt>
					<dd>{system.serial ?? '–'}</dd>
					<dt>Discovered</dt>
					<dd>{new Date(system.synced_at).toLocaleString()}</dd>
				</dl>
				<table>
					<tbody>
						{#each readingsOf(system.id) as reading (reading.name)}
							<tr>
								<td>{reading.name}</td>
								<td><span class="atlas-badge" data-status={reading.status}>{format(reading.value, reading.unit)}</span></td>
							</tr>
						{/each}
					</tbody>
				</table>
			</section>
		{/each}
	{/if}
</div>

<style>
	h3,
	p,
	dl {
		margin: 0;
	}

	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: var(--atlas-space-xs) var(--atlas-space-md);
	}

	dt {
		color: var(--atlas-color-text-muted);
	}

	dd {
		margin: 0;
	}

	.atlas-badge[data-status='ok'] {
		color: var(--color-success);
	}

	.atlas-badge[data-status='warning'] {
		color: var(--color-warning);
	}

	.atlas-badge[data-status='critical'] {
		color: var(--color-danger);
	}
</style>
