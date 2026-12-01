<script lang="ts">
	import ActionConfirmation from './ActionConfirmation.svelte';
	import { nameOf } from '#lib/stores/guids.ts';
	import { rejectJoinRequest, type ApiResponse } from '#lib/stores/remote.ts';

	let { entityId, userId, accept }: {
		entityId: string;
		userId: string;
		accept?: () => Promise<ApiResponse>;
	} = $props();
</script>

<div class="row right action-row">
	{#if !accept}
		<button class="grey" disabled><p>pending pair</p></button>
	{/if}
	<ActionConfirmation inline hideArrow={!!accept} name="reject"
		message={`reject ${nameOf(userId)}’s request to join ${nameOf(entityId)}?`}
		navigate={false} action={() => rejectJoinRequest(entityId, userId)} />
	{#if accept}
		<ActionConfirmation inline name="accept"
			message={`accept ${nameOf(userId)} into ${nameOf(entityId)}?`}
			navigate={false} action={accept} />
	{/if}
</div>
