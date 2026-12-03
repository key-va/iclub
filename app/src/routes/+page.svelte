<script lang="ts">
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { local } from '#lib/stores/local.ts';
	import { hrefOf } from '#lib/stores/guids.ts';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';

	// The home route only decides where to send the user
	onMount(() => {
		const { caller_id, device_id } = $local;

		goto(caller_id && device_id ? hrefOf(caller_id) : '/login', { replaceState: true });
	});
</script>

<SummaryHelp>
	<p class="info center" role="status">...loading...</p>
</SummaryHelp>
