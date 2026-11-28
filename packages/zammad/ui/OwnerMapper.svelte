<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { failureMessage, userName, type UserMappingData, type ZammadAtlasUser } from './types.js';

	/**
	 * A Zammad user identifier with the Atlas user it is mapped to; managers can link or change
	 * it in place (`set-mapping` / `delete-mapping`).
	 */
	let {
		atlas,
		owner,
		mappedUser,
		subtitle,
		onchange
	}: {
		atlas?: AtlasContext;
		owner: string;
		mappedUser?: ZammadAtlasUser;
		subtitle?: string;
		onchange?: (user: ZammadAtlasUser | undefined) => void;
	} = $props();

	const canManage = $derived(!!atlas?.user.permissions.includes('organization:manage'));
	let editing = $state(false);
	let data = $state<UserMappingData | null>(null);
	let selected = $state('');
	let busy = $state(false);
	let failure = $state('');

	async function edit() {
		if (!atlas) return;
		editing = true;
		failure = '';
		if (data) return;
		try {
			data = await atlas.api.call<UserMappingData>('members-and-mappings');
			selected = data.mappings[owner] ?? mappedUser?.id ?? '';
		} catch (reason) {
			failure = failureMessage(reason, 'Could not load Atlas users.');
		}
	}

	async function save(remove = false) {
		if (!atlas || busy || (!remove && !selected)) return;
		busy = true;
		try {
			data = await atlas.api.call<UserMappingData>(remove ? 'delete-mapping' : 'set-mapping', {
				zammad_user_id: owner,
				...(remove ? {} : { atlas_user_id: selected })
			});
			const member = remove ? undefined : data.members.find((m) => m.id === selected);
			onchange?.(
				member
					? {
							id: member.id,
							given_name: member.given_name,
							family_name: member.family_name,
							email: member.email,
							profile_picture: member.picture
						}
					: undefined
			);
			editing = false;
			atlas.toast(remove ? 'Atlas user link removed' : 'Zammad user linked to Atlas', 'success');
		} catch (reason) {
			atlas.toast(failureMessage(reason, 'Could not save the user mapping.'), 'danger');
		} finally {
			busy = false;
		}
	}
</script>

<span class="mapper">
	<span class="identity">
		{#if mappedUser}
			<strong>{userName(mappedUser)}</strong>
			<span class="atlas-muted atlas-small">{subtitle ?? mappedUser.email}</span>
		{:else}
			<strong>{owner}</strong>
			<span class="atlas-muted atlas-small">{subtitle ?? 'Zammad user'}</span>
		{/if}
	</span>
	{#if canManage && !editing}
		<button type="button" data-size="sm" data-variant="link" onclick={edit}>
			{mappedUser ? 'Change link' : 'Link Atlas user'}
		</button>
	{/if}
</span>

{#if editing}
	<div class="editor atlas-card">
		{#if failure}
			<span class="atlas-error">{failure}</span>
		{:else if !data}
			<span class="atlas-muted">Loading…</span>
		{:else}
			<label>
				Atlas user for <code>{owner}</code>
				<select bind:value={selected}>
					<option value="">Select a user…</option>
					{#each data.members as member (member.id)}
						<option value={member.id}>{userName(member)} · {member.email}</option>
					{/each}
				</select>
			</label>
		{/if}
		<div class="atlas-row">
			<span>
				{#if data?.mappings[owner] || mappedUser}
					<button type="button" data-size="sm" data-variant="danger" disabled={busy} onclick={() => save(true)}>
						Remove link
					</button>
				{/if}
			</span>
			<span class="actions">
				<button type="button" data-size="sm" onclick={() => (editing = false)}>Cancel</button>
				<button type="button" data-size="sm" data-variant="primary" disabled={busy || !selected} onclick={() => save()}>
					Save link
				</button>
			</span>
		</div>
	</div>
{/if}

<style>
	.mapper {
		display: inline-flex;
		align-items: center;
		gap: var(--atlas-space-sm);
		min-width: 0;
	}
	.identity {
		display: inline-flex;
		flex-direction: column;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.editor {
		display: grid;
		gap: var(--atlas-space-sm);
		margin-top: var(--atlas-space-sm);
	}
	label {
		display: grid;
		gap: var(--atlas-space-xs);
	}
	.actions {
		display: inline-flex;
		gap: var(--atlas-space-xs);
	}
</style>
