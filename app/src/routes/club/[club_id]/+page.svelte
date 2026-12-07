<script lang="ts">
	import { page } from '$app/state';
	import { publicClub } from '#lib/stores/club.ts';
	import ClubHelp from '#lib/components/ClubHelp.svelte';
	import NotFound from '#lib/components/NotFound.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import { local } from '#lib/stores/local.ts';
	import { entities, guids, hrefOf, imageOf, isBrowsableEntity } from '#lib/stores/guids.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';

	const isLoggedIn = $derived(Boolean($local.caller_id && $local.device_id && $local.connect_key));

	const club = $derived($publicClub?.clubId === page.params.club_id ? $publicClub : null);
	const details = $derived(club?.entity);
	const address = $derived([details?.street, details?.suburb, details?.postcode].filter(Boolean).join(', '));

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
	{#if club}
		<EntityHeader title={club.name} subtitle="club" image={club.icon} />
		<SummaryHelp>
			<p class="info center">
				<strong>{club.name}</strong>
				{#if details?.description}<br />{details.description}{/if}
				{#if address}<br />{address}{/if}
				{#if details?.url}<br />{details.url}{/if}
			</p>
			{#snippet help()}<ClubHelp />{/snippet}
		</SummaryHelp>
		{#if isLoggedIn && $guids.loaded}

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
				{:else if section.create}
					<RouteLink
						href={`/${section.type}/create${section.type === 'team' ? '' : nameQuery}`}
						title={section.create}
						description={section.description}
					/>
				{/if}
			{/each}
		{/if}
	{:else}
		<NotFound />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
