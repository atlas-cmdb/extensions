<svelte:options customElement={{ tag: 'zammad-settings' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, Card, DataGrid, Icon, StatusBadge } from '@atlas-cmdb/ui/components';
	import { failureMessage, ownerName, userName, type HealthResult, type UserMappingData } from './types.js';

	/** Below the settings form: connection check, owner mappings and the Zammad-side setup. */
	let { atlas }: { atlas?: AtlasContext } = $props();

	let health = $state<HealthResult | null>(null);
	let healthFailure = $state('');
	let data = $state<UserMappingData | null>(null);
	let mappingFailure = $state('');
	let zammadUserId = $state('');
	let atlasUserId = $state('');
	let saving = $state(false);
	const canManage = $derived(!!atlas?.user.permissions.includes('organization:manage'));
	const mappings = $derived(
		Object.entries(data?.mappings ?? {}).map(([owner, userId]) => {
			const user = data?.members.find((member) => member.id === userId);
			return { id: owner, name: userName(user), email: user?.email };
		})
	);
	const unmapped = $derived((data?.owners ?? []).filter((owner) => !(owner in (data?.mappings ?? {}))));
	const inboundUrl = $derived(
		atlas ? `${location.origin}/api/v1/organizations/${atlas.org.id}/extensions/zammad/inbound` : ''
	);

	$effect(() => {
		if (!atlas) return;
		atlas.api
			.call<HealthResult>('health')
			.then((result) => (health = result))
			.catch((reason) => (healthFailure = failureMessage(reason, 'Connection check failed.')));
		if (atlas.user.permissions.includes('organization:manage'))
			atlas.api
				.call<UserMappingData>('members-and-mappings')
				.then((result) => (data = result))
				.catch((reason) => (mappingFailure = failureMessage(reason, 'Could not load the user mappings.')));
	});

	async function save() {
		if (!atlas || !zammadUserId.trim() || !atlasUserId || saving) return;
		saving = true;
		try {
			data = await atlas.api.call<UserMappingData>('set-mapping', {
				zammad_user_id: zammadUserId,
				atlas_user_id: atlasUserId
			});
			zammadUserId = '';
			atlasUserId = '';
			atlas.toast('User mapping saved', 'success');
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not save the user mapping.'), 'danger');
		} finally {
			saving = false;
		}
	}

	async function copyUrl() {
		try {
			await navigator.clipboard.writeText(inboundUrl);
			atlas?.toast('Copied', 'success');
		} catch {
			atlas?.toast('Copying is not allowed here. Select the address and copy it yourself.', 'danger');
		}
	}

	async function remove(owner: string) {
		if (!atlas) return;
		try {
			data = await atlas.api.call<UserMappingData>('delete-mapping', { zammad_user_id: owner });
			atlas.toast('User mapping removed', 'success');
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not remove the user mapping.'), 'danger');
		}
	}
</script>

{#snippet removeButton(mapping: { id: string })}
	<Button size="sm" transparent title="Remove" aria-label="Remove the mapping of {mapping.id}" onclick={() => remove(mapping.id)}>
		<Icon icon="trash" />
	</Button>
{/snippet}

{#snippet connection()}
	{#if healthFailure}
		<StatusBadge label="Unavailable" variant="danger" dot />
	{:else if health}
		<StatusBadge label="Connected" variant="success" dot />
	{/if}
{/snippet}

{#snippet packageState()}
	{#if health && health.atlas_package !== null}
		<StatusBadge
			label={health.atlas_package ? 'Installed' : 'Not installed'}
			variant={health.atlas_package ? 'success' : 'warning'}
			dot
		/>
	{/if}
{/snippet}

<div class="atlas-stack">
	<Card title="Connection" header={connection}>
		{#if healthFailure}
			<p class="atlas-error" role="alert">{healthFailure}</p>
		{:else if !health}
			<p class="atlas-muted" role="status"><Icon icon="arrow-repeat" spin margin="right" />Checking Zammad…</p>
		{:else}
			<p>{health.message}</p>
			<p class="atlas-muted atlas-small">
				{health.route === 'agent' ? 'Through an Atlas agent.' : 'Directly, with the API token.'}
			</p>
		{/if}
	</Card>

	{#if canManage}
		<Card
			title="User mappings"
			description="Link a Zammad user to a member of this organization. Tickets then show their Atlas profile."
		>
			<div class="atlas-stack">
				{#if mappingFailure}
					<p class="atlas-error" role="alert">{mappingFailure}</p>
				{:else if !data}
					<p class="atlas-muted" role="status"><Icon icon="arrow-repeat" spin margin="right" />Loading…</p>
				{:else}
					<form onsubmit={(event) => (event.preventDefault(), save())}>
						<label>
							Zammad user
							<input type="text" placeholder="User ID, login, or name" bind:value={zammadUserId} />
						</label>
						<label>
							Atlas user
							<select bind:value={atlasUserId}>
								<option value="">Select a user…</option>
								{#each data.members as member (member.id)}
									<option value={member.id}>{userName(member)} · {member.email}</option>
								{/each}
							</select>
						</label>
						<Button type="submit" variant="primary" loading={saving} disabled={!zammadUserId.trim() || !atlasUserId}>
							Save mapping
						</Button>
					</form>
					{#if unmapped.length}
						<div class="chips">
							<span class="atlas-muted atlas-small">From recent tickets:</span>
							{#each unmapped as owner (owner)}
								<Button size="xs" pill title={owner} onclick={() => (zammadUserId = owner)}>
									<Icon icon="plus" margin="right" />{ownerName({ owner })}
								</Button>
							{/each}
						</div>
					{/if}
					{#if mappings.length}
						<DataGrid
							plain
							label="User mappings"
							rows={mappings}
							columns={[
								{ id: 'id', header: 'Zammad user', sortable: true, wrap: true },
								{ id: 'name', header: 'Atlas user', sortable: true },
								{ id: 'email', header: 'Email', muted: true, hideBelow: 640 },
								{ id: 'remove', header: '', cell: removeButton, width: 70, align: 'end' }
							]}
						/>
					{/if}
				{/if}
			</div>
		</Card>
	{/if}

	<Card
		title="Atlas package in Zammad"
		description="With it, agents link tickets to Atlas assets in Zammad, and you change those links from Atlas too. Without it, the Tickets page still works."
		header={packageState}
	>
		<p>Enter this in the settings of the package in Zammad:</p>
		<dl>
			<dt>Atlas base URL</dt>
			<dd class="url">
				<code>{inboundUrl}</code>
				<Button size="sm" onclick={copyUrl}><Icon icon="clipboard" margin="right" />Copy</Button>
			</dd>
			<dt>Atlas token</dt>
			<dd>
				Create an inbound token on this extension's <strong>Configure</strong> page and paste it. It is shown once.
			</dd>
			<dt>Webhook secret</dt>
			<dd>
				The same value as <strong>Webhook secret</strong> above. Zammad signs its messages with it, so Atlas refreshes
				an asset's tickets at once.
			</dd>
		</dl>
	</Card>
</div>

<style>
	p,
	dl,
	dd {
		margin: 0;
	}
	form {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: var(--atlas-space-sm);
	}
	form label {
		flex: 1 1 14rem;
	}
	.chips,
	.url {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--atlas-space-xs) var(--atlas-space-sm);
	}
	dl {
		display: grid;
		gap: 0.15rem;
		margin-top: var(--atlas-space-md);
	}
	dt {
		font-weight: 600;
	}
	dd:not(:last-child) {
		margin-bottom: var(--atlas-space-md);
	}
	code {
		padding: 0.35rem 0.6rem;
		border-radius: var(--atlas-radius-sm);
		background: var(--atlas-color-surface-sunken);
		overflow-wrap: anywhere;
	}
</style>
