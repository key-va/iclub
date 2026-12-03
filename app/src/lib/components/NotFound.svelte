<script lang="ts">
	import { goto } from '$app/navigation';
	import { clearSession } from '#lib/stores/auth.ts';
	import { branding } from '#lib/stores/branding.ts';
	import { guids } from '#lib/stores/guids.ts';
	import EntityHeader from './EntityHeader.svelte';
	import HelpText from './HelpText.svelte';
	import SummaryHelp from './SummaryHelp.svelte';

	let { waitForGraph = false }: { waitForGraph?: boolean } = $props();
	let resetting = $state(false);

	async function reset() {
		if (resetting) return;
		resetting = true;
		try {
			await clearSession();
			await goto('/login', { replaceState: true });
		} finally {
			resetting = false;
		}
	}
</script>

{#if waitForGraph && (!$guids.loaded || $guids.refreshing)}
	<div role="status">
		{#if $guids.error}
			<EntityHeader title="Could not load app data" subtitle="error loading" />
		{:else}
			<EntityHeader title="Loading" subtitle="please wait" />
		{/if}
	</div>
{:else}
	<EntityHeader title="Not Found" subtitle="error loading" image={$branding.icon} />
	<SummaryHelp>
		<p class="info center"><strong>Double Fault</strong><br />Somethings gone wrong, and that page could not be found</p>
		{#snippet actions()}
			<button type="button" class="blue" aria-label="reset" onclick={reset} disabled={resetting}>
				<p>{resetting ? 'resetting…' : 'reset'}</p>
			</button>
		{/snippet}
		{#snippet help()}
			<HelpText topic="feature.not_found"
				fallback="The item you are looking for may have been deleted or archived. If you are having trouble with you own account, use the 'reset' button to flush app data and try logging in again." />
		{/snippet}
	</SummaryHelp>
{/if}
