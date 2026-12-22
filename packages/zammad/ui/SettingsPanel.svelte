<svelte:options customElement={{ tag: 'zammad-settings' }} />

<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { DataGrid } from '@atlas-cmdb/ui/components';
	import { failureMessage, userName, type HealthResult, type UserMappingData } from './types.js';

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
	<button type="button" data-size="sm" onclick={() => remove(mapping.id)}>Remove</button>
{/snippet}

<div class="atlas-stack">
	<section class="atlas-card">
		<h3>Zammad status</h3>
		{#if healthFailure}
			<p><span class="atlas-badge">Unavailable</span> <span class="atlas-error">{healthFailure}</span></p>
		{:else if !health}
			<p class="atlas-muted">Checking Zammad…</p>
		{:else}
			<p><span class="atlas-badge">Connected</span> {health.message}</p>
			<p class="atlas-muted atlas-small">
				{health.route === 'agent' ? 'Through an Atlas agent.' : 'Directly, with the API token.'}
				{health.atlas_package === true
					? 'The Atlas package is installed in Zammad: ticket links are managed there and from Atlas.'
					: health.atlas_package === false
						? 'The Atlas package is not installed in Zammad: tickets cannot be linked to assets until it is.'
						: ''}
			</p>
		{/if}
	</section>

	{#if canManage}
		<section class="atlas-card">
			<h3>User mappings</h3>
			<p class="atlas-muted">
				Link a Zammad owner identifier to a member of this Atlas organization. Ticket pages then show the Atlas profile.
			</p>
			{#if mappingFailure}
				<p class="atlas-error">{mappingFailure}</p>
			{:else if !data}
				<p class="atlas-muted">Loading…</p>
			{:else}
				<form class="atlas-row form" onsubmit={(event) => (event.preventDefault(), save())}>
					<label>
						Zammad owner identifier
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
					<button type="submit" data-variant="primary" disabled={saving || !zammadUserId.trim() || !atlasUserId}>
						Save mapping
					</button>
				</form>
				{#if unmapped.length}
					<div>
						<span class="atlas-muted atlas-small">Detected in recent tickets</span>
						<div class="chips">
							{#each unmapped as owner (owner)}
								<button type="button" data-size="sm" onclick={() => (zammadUserId = owner)}>{owner}</button>
							{/each}
						</div>
					</div>
				{/if}
				{#if mappings.length}
					<DataGrid
						plain
						label="User mappings"
						rows={mappings}
						columns={[
							{ id: 'id', header: 'Zammad owner', sortable: true, wrap: true },
							{ id: 'name', header: 'Atlas user', sortable: true },
							{ id: 'email', header: 'Email', muted: true, hideBelow: 640 },
							{ id: 'remove', header: '', cell: removeButton, width: 100, align: 'end' }
						]}
					/>
				{/if}
			{/if}
		</section>
	{/if}

	<section class="atlas-card">
		<h3>Zammad side: the Atlas package</h3>
		<p>
			With the Atlas package installed in Zammad, agents link tickets to Atlas assets in Zammad, and this extension shows
			and changes those links. In the package's settings in Zammad, enter:
		</p>
		<ul>
			<li>Atlas base URL: <code>{inboundUrl}</code></li>
			<li>
				Atlas token: create an inbound token on this extension's <strong>Configure</strong> page in Atlas and paste it
				(it is shown once).
			</li>
			<li>
				Webhook secret: the same value as <strong>Webhook secret</strong> above. Zammad signs its ticket-link
				webhooks with it, so Atlas refreshes an asset's tickets at once.
			</li>
		</ul>
		<p class="atlas-muted atlas-small">
			Without the package, tickets cannot be linked to assets: the Tickets pages still work, the asset tab stays
			empty.
		</p>
	</section>
</div>

<style>
	h3,
	p {
		margin: 0;
	}
	section {
		display: grid;
		gap: var(--atlas-space-sm);
	}
	.form {
		align-items: flex-end;
		justify-content: flex-start;
		flex-wrap: wrap;
	}
	label {
		display: grid;
		gap: var(--atlas-space-xs);
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--atlas-space-xs);
		margin-top: var(--atlas-space-xs);
	}
	ul {
		margin: 0;
		padding-left: 1.2rem;
	}
	code {
		overflow-wrap: anywhere;
	}
</style>
