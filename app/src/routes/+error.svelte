<script lang="ts">
	import { page } from '$app/state';
	import NotFound from '#lib/components/NotFound.svelte';
</script>

<div class="page">
	{#if page.status === 404}
		<NotFound />
	{:else}
		<p class="info center" role="alert">{page.error?.message ?? 'Error loading'}</p>
	{/if}
</div>
