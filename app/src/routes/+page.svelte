<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { local } from '#lib/stores/local.ts';
	import { hrefOf } from '#lib/stores/guids.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';

	// The home route only decides where to send the user
	onMount(() => {
		const { caller_id, device_id } = $local;

		goto(caller_id && device_id ? hrefOf(caller_id) : '/login', { replaceState: true });
	});
</script>

<div role="status">
	<EntityHeader title="Loading" subtitle="please wait" />
</div>
