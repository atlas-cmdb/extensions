<script lang="ts">
	import type { AtlasContext } from '@atlas-cmdb/ui';
	import { Button, Icon } from '@atlas-cmdb/ui/components';
	import Person from './Person.svelte';
	import { failureMessage, ownerName, userName, type UserMappingData, type ZammadAtlasUser } from './types.js';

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

<Person name={ownerName({ owner })} user={mappedUser} {subtitle}>
	{#if canManage && !editing}
		<button type="button" class="link" data-variant="link" onclick={edit}>
			{mappedUser ? 'Change' : 'Link to Atlas user'}
		</button>
	{/if}
</Person>

{#if editing}
	<div class="editor">
		{#if failure}
			<span class="atlas-error" role="alert">{failure}</span>
		{:else if !data}
			<span class="atlas-muted" role="status"><Icon icon="arrow-repeat" spin margin="right" />Loading…</span>
		{:else}
			<label>
				Atlas user for {ownerName({ owner })}
				<select bind:value={selected}>
					<option value="">Select a user…</option>
					{#each data.members as member (member.id)}
						<option value={member.id}>{userName(member)} · {member.email}</option>
					{/each}
				</select>
			</label>
		{/if}
		<div class="actions">
			<Button size="sm" variant="primary" loading={busy} disabled={!selected} onclick={() => save()}>Save</Button>
			<Button size="sm" onclick={() => (editing = false)}>Cancel</Button>
			{#if data?.mappings[owner] || mappedUser}
				<Button size="sm" variant="danger" transparent disabled={busy} onclick={() => save(true)}>Remove link</Button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.link {
		font-size: var(--atlas-font-size-sm);
		font-weight: 400;
	}
	.editor {
		display: grid;
		gap: var(--atlas-space-sm);
		max-width: 26rem;
		margin-top: var(--atlas-space-sm);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--atlas-space-xs);
	}
</style>
