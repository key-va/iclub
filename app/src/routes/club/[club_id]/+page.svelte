<script lang="ts">
	import { page } from '$app/state';
	import { publicClub } from '#lib/stores/club.ts';
	import { onMount } from 'svelte';
	import HelpInlineText from '#lib/components/HelpInlineText.svelte';
	import PageActions from '#lib/components/PageActions.svelte';
	import { helpStrings, loadHelpStrings } from '#lib/stores/helpStrings.ts';
	import NotFound from '#lib/components/NotFound.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import { local } from '#lib/stores/local.ts';
	import { activitySections, entities, guids, hrefOf, imageOf, isBrowsableEntity } from '#lib/stores/guids.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';

	const isLoggedIn = $derived(Boolean($local.caller_id && $local.device_id && $local.connect_key));

	const club = $derived($publicClub?.clubId === page.params.club_id ? $publicClub : null);
	const details = $derived(club?.entity);
	const address = $derived([details?.street, details?.suburb, details?.postcode].filter(Boolean).join(', '));

	let showHelp = $state(false);
	const showDirectory = $derived(isLoggedIn && $guids.loaded);
	const strings = $derived($helpStrings.status === 'ready' ? $helpStrings.strings : {});
	const intro = $derived(strings['feature.club']);
	onMount(() => { void loadHelpStrings(); });

	let filter = $state('');
	function clearFilter() {
		filter = '';
	}

	const browsable = $derived($entities.filter((entity) => entity.pk === 'user' || isBrowsableEntity(entity))
		.sort((a, b) => (a.name ?? 'no name').localeCompare(b.name ?? 'no name')));

	const sections = [
		{ type: 'ladder', title: 'Ladders', createTitle: 'New Ladder', createDescription: 'create a new ladder' },
		{ type: 'comp', title: 'Competitions', createTitle: 'New Competition', createDescription: 'create a new competition' },
		{ type: 'group', title: 'Groups', createTitle: 'New Group', createDescription: 'create a new group' },
		{ type: 'team', title: 'Teams', createTitle: 'New Team', createDescription: 'create a new team' },
		{ type: 'league', title: 'Leagues', createTitle: 'New League', createDescription: 'create a new league' }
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
	const users = $derived(filtered.filter((entity) => entity.pk === 'user'));
</script>

{#snippet shortHelp(type: string, title: string)}
	{@const text = strings[`feature.${type}`]}
	{#if typeof text === 'string' && text.trim()}
		<p class="info section-help"><strong>{title}</strong><br /><HelpInlineText {text} /></p>
	{/if}
{/snippet}

{#snippet entityRow(entity: (typeof filtered)[number])}
	<RouteLink
		href={hrefOf(entity.rk)}
		title={entity.name ?? 'no name'}
		description={entity.pk}
		image={imageOf(entity.rk)}
	/>
{/snippet}

<div class="page">
	{#if club}
		<EntityHeader title={club.name} subtitle="club" image={club.icon} />
		<SummaryHelp>
			<p class="info center"><strong>{club.name}</strong></p>
			{#if details?.description || address || (typeof intro === 'string' && intro.trim())}
				<p class="info center summary-copy">
					{#if details?.description}{details.description}<br />{/if}
					{#if address}{address}<br />{/if}
					{#if typeof intro === 'string'}<HelpInlineText text={intro} />{/if}
				</p>
			{/if}
		</SummaryHelp>
		{#if showHelp}
			<div class="group">
				{#each sections as section (section.type)}
					{@render shortHelp(section.type, section.title)}
				{/each}
				{@render shortHelp('user', 'Users')}
			</div>
		{/if}

		<PageActions open={showHelp} onclick={() => {
			showHelp = !showHelp;
			if (showHelp) void loadHelpStrings();
		}} />

		{#if showDirectory}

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

			{#each activitySections as section (section.title)}
				{@const items = section.types.flatMap(type => filtered.filter(entity => entity.pk === type))}
				<HiddenOptions title={section.title} badge={items.length} />
				{#if items.length}
					<div class="group">
						{#each items as entity (entity.rk)}
							{@render entityRow(entity)}
						{/each}
					</div>
				{/if}
			{/each}

			<HiddenOptions title="Users">
				{#each users as user (user.rk)}
					{@render entityRow(user)}
				{:else}
					<p class="info center">No users found</p>
				{/each}
			</HiddenOptions>
			<HiddenOptions title="More Options" inline={false}>
				{#each sections as section (section.type)}
					<RouteLink
						href={`/${section.type}/create${section.type === 'team' ? '' : nameQuery}`}
						title={section.createTitle}
						description={section.createDescription}
					/>
				{/each}
			</HiddenOptions>
		{/if}
	{:else}
		<NotFound />
	{/if}
</div>

<style>
	.section-help { padding: 0.5em 2em; }

	.page {
		width: 100%;
	}
</style>
