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
	import { entities, guids, hrefOf, imageOf, isBrowsableEntity } from '#lib/stores/guids.ts';

	import ActionLink from '#lib/components/ActionLink.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';

	const isLoggedIn = $derived(Boolean($local.caller_id && $local.device_id && $local.connect_key));

	const club = $derived($publicClub?.clubId === page.params.club_id ? $publicClub : null);
	const details = $derived(club?.entity);
	const address = $derived([details?.street, details?.suburb, details?.postcode].filter(Boolean).join(', '));

	let showHelp = $state(false);
	const showDirectory = $derived(isLoggedIn && $guids.loaded);
	const strings = $derived($helpStrings.status === 'ready' ? $helpStrings.strings : {});
	const intro = $derived(strings['feature.club'] ??
		'Intra Club helps you participate in ladders, competitions, teams and groups. Browse below to find your and join club activities.');
	onMount(() => { void loadHelpStrings(); });

	let filter = $state('');
	function clearFilter() {
		filter = '';
	}

	const browsable = $derived($entities.filter((entity) => entity.pk === 'user' || isBrowsableEntity(entity))
		.sort((a, b) => (a.name ?? 'no name').localeCompare(b.name ?? 'no name')));

	const sections = [
		{ type: 'ladder', title: 'Ladders', create: 'Create Ladder' },
		{ type: 'comp', title: 'Comps', create: 'Create Competition' },
		{ type: 'group', title: 'Groups', create: 'Create Group' },
		{ type: 'team', title: 'Teams', create: 'Create Team' }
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
			<p class="info center">
				<strong>{club.name}</strong>
				{#if details?.description}<br />{details.description}{/if}
				{#if address}<br />{address}{/if}
				<br /><HelpInlineText text={typeof intro === 'string' ? intro : ''} />
			</p>
		</SummaryHelp>
		<PageActions open={showHelp} onclick={() => {
			showHelp = !showHelp;
			if (showHelp) void loadHelpStrings();
		}} />

		{#if showHelp}
			<div class="group">
				{#each sections as section (section.type)}
					{@render shortHelp(section.type, section.title)}
				{/each}
				{@render shortHelp('user', 'Users')}
			</div>
		{/if}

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

			{#if filtered.some(isBrowsableEntity)}
				<div class="group">
					{#each sections as section (section.type)}
						{#each filtered.filter((entity) => entity.pk === section.type) as entity (entity.rk)}
							{@render entityRow(entity)}
						{/each}
					{/each}
				</div>
			{/if}

			{#if showHelp}
				<div class="row right action-row create-links">
					{#each sections as section (section.type)}
						<ActionLink
							href={`/${section.type}/create${section.type === 'team' ? '' : nameQuery}`}
							name={section.create}
						/>
					{/each}
				</div>
			{/if}

			<HiddenOptions title="Users" badge={users.length} />
			{#each users as user (user.rk)}
				{@render entityRow(user)}
			{/each}
		{/if}
	{:else}
		<NotFound />
	{/if}
</div>

<style>
	.section-help { padding: 0.5em 2em; }
	.create-links { flex-wrap: wrap; }

	.page {
		width: 100%;
	}
</style>
