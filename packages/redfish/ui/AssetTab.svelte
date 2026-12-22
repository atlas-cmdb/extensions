<svelte:options customElement={{ tag: 'redfish-asset-tab' }} />

<script lang="ts">
	import { count, type AssetTabContext, type AtlasContext } from '@atlas-cmdb/ui';
	import { Button, Card, EmptyState, Icon, StatusBadge } from '@atlas-cmdb/ui/components';
	import { failureMessage, formatDate, healthVariant, type AssetSystems } from './types.js';

	/**
	 * The Redfish system linked to this asset with its live readings. Readings come from the
	 * server part's 30 s cache, so polling every 10 s costs the BMC nothing extra.
	 */
	let { atlas, context }: { atlas?: AtlasContext; context?: AssetTabContext } = $props();

	const element = $host();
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
				count(element, next.systems.length);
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
		<p class="atlas-error" role="alert"><Icon icon="exclamation-triangle" margin="right" />{failure}</p>
	{/if}

	{#if !result}
		{#if !failure}<p class="atlas-muted" role="status"><Icon icon="arrow-repeat" spin margin="right" />Loading…</p>{/if}
	{:else if result.systems.length === 0}
		<Card>
			<EmptyState
				icon="hdd-rack"
				title="No Redfish system linked"
				description="Link the server's system to this asset to see its live readings here."
			>
				{#snippet actions()}
					<Button size="sm" onclick={() => atlas?.navigate('x/redfish/systems')}>Open Redfish systems</Button>
				{/snippet}
			</EmptyState>
		</Card>
	{:else}
		{#each result.systems as system (system.id)}
			{@const readings = readingsOf(system.id)}
			<Card
				title={system.name ?? system.system_path}
				description={[system.manufacturer, system.model].filter(Boolean).join(' ') || undefined}
			>
				{#snippet header()}
					{#if system.health}<StatusBadge label={system.health} variant={healthVariant(system.health)} dot />{/if}
				{/snippet}
				<dl>
					<div><dt>Serial number</dt><dd>{system.serial ?? '–'}</dd></div>
					<div><dt>Endpoint</dt><dd>{system.endpoint}</dd></div>
					<div><dt>Discovered</dt><dd>{formatDate(system.synced_at)}</dd></div>
				</dl>
				{#if readings.length}
					<h4>Live readings</h4>
					<ul>
						{#each readings as reading (reading.name)}
							<li>
								<span class="atlas-muted atlas-small">{reading.name}</span>
								<span class="value">
									{format(reading.value, reading.unit)}
									{#if reading.status === 'warning' || reading.status === 'critical'}
										<StatusBadge size="xs" label={reading.status === 'critical' ? 'Critical' : 'Warning'} variant={healthVariant(reading.status)} />
									{/if}
								</span>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="atlas-muted">No readings available.</p>
				{/if}
			</Card>
		{/each}
	{/if}
</div>

<style>
	h4,
	p,
	dl,
	dd,
	ul {
		margin: 0;
	}

	h4 {
		margin: var(--atlas-space-lg) 0 var(--atlas-space-sm);
	}

	dl,
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));
		gap: var(--atlas-space-md);
	}

	dt {
		color: var(--atlas-color-text-muted);
		font-size: var(--atlas-font-size-sm);
	}

	dd {
		overflow-wrap: anywhere;
	}

	ul {
		gap: var(--atlas-space-sm);
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		flex-direction: column;
		padding: 0.65rem 0.85rem;
		border: 1px solid var(--atlas-color-border);
		border-radius: var(--atlas-radius-md);
		overflow-wrap: anywhere;
	}

	.value {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-sm);
		font-size: 1.05rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
</style>
