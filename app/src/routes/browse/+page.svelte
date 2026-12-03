<script lang="ts">
	import { branding } from '#lib/stores/branding.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import { local } from '#lib/stores/local.ts';
	import { entities, hrefOf, imageOf, isBrowsableEntity } from '#lib/stores/guids.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';

	const isLoggedIn = $derived(Boolean($local.caller_id && $local.device_id));

	let filter = $state('');
	function clearFilter() {
		filter = '';
	}

	const browsable = $derived($entities.filter((entity) => entity.pk === 'user' || isBrowsableEntity(entity))
		.sort((a, b) => (a.name ?? 'no name').localeCompare(b.name ?? 'no name')));

	const sections = [
		{ type: 'ladder', title: 'Ladders', create: 'New Ladder', description: 'create a new ladder' },
		{ type: 'comp', title: 'Competitions', create: 'New Competition', description: 'create a new comp' },
		{ type: 'team', title: 'Teams', create: 'New Team', description: 'create a new team' },
		{ type: 'group', title: 'Groups', create: 'New Group', description: 'create a new group' },
		{ type: 'user', title: 'Users' }
	];
	const search = $derived(filter.trim());
	const nameQuery = $derived(search ? `?name=${encodeURIComponent(search)}` : '');

	const filtered = $derived.by(() => {
		const q = search.toLowerCase();
		if (!q) return browsable;
		return browsable.filter((e) =>
			`${e.name ?? ''} ${e.pk}`.toLowerCase().includes(q)
		);
	});
</script>

<div class="page">
	<EntityHeader
		title={$branding.name}
		subtitle="browse"
		image={$branding.icon}
	/>

	<RouteLink href="/about" title="About" description="help and about" isWhite />

	<div class="group">
		<div class="row right">
			<input
				type="text"
				placeholder="filter"
				autocomplete="off"
				bind:value={filter}
			/>
			<button aria-label="Filter" onclick={() => clearFilter()}>
				<svg
					viewBox="0 0 24 24"
					width="1rem"
					height="1rem"
					fill="none"
					stroke="currentColor"
					stroke-width="3"
					stroke-linecap="round"
					stroke-linejoin="round"
					role="img"
				>
					<path d="M18 6 6 18M6 6l12 12" />
				</svg>
			</button>
		</div>
	</div>

	{#each sections as section (section.type)}
		{@const items = filtered.filter((entity) => entity.pk === section.type)}
		{#if items.length}
			<HiddenOptions title={section.title} badge={items.length} />
			{#each items as entity (entity.rk)}
				<RouteLink
					href={hrefOf(entity.rk)}
					title={entity.name ?? 'no name'}
					description={entity.pk}
					image={imageOf(entity.rk)}
				/>
			{/each}
		{:else if isLoggedIn && section.create}
			<RouteLink
				href={`/${section.type}/create${section.type === 'team' ? '' : nameQuery}`}
				title={section.create}
				description={section.description}
			/>
		{/if}
	{/each}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
