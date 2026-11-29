<script lang="ts">
	import { entityOf, hrefOf, imageOf, nameOf, relationsOf, typeOf, type GuidRow } from '#lib/stores/guids.ts';
	import HiddenOptions from './hiddenOptions.svelte';
	import RouteLink from './routeLink.svelte';

	let {
		entityId,
		title,
		isAdmin = (row) => row.is_admin === true
	}: {
		entityId: string;
		title: string;
		isAdmin?: (row: GuidRow) => boolean;
	} = $props();

	const admins = $derived(relationsOf(entityId)
		.filter((row) => typeOf(row.rk) === 'user' && row.state !== 'left' && isAdmin(row) && entityOf(row.rk))
		.sort((a, b) => nameOf(a.rk).localeCompare(nameOf(b.rk))));
</script>

{#if admins.length}
	<HiddenOptions {title}>
		{#each admins as admin (admin.rk)}
			<RouteLink href={hrefOf(admin.rk)} title={nameOf(admin.rk)} image={imageOf(admin.rk)} />
		{/each}
	</HiddenOptions>
{/if}
