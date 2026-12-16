<script lang="ts">
	import { branding } from '#lib/stores/branding.ts';
	import NotFound from '#lib/components/NotFound.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import MatchRecord from '#lib/components/matches/MatchRecord.svelte';
	import UserCompetition from '#lib/components/competitions/UserCompetition.svelte';
	import MatchHistory from '#lib/components/matches/MatchHistory.svelte';
	import UserGroup from '#lib/components/groups/UserGroup.svelte';
	import UserLeague from '#lib/components/leagues/UserLeague.svelte';
	import UserTeam from '#lib/components/teams/UserTeam.svelte';

	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import { page } from '$app/state';
	import { local } from '#lib/stores/local.ts';
	import {
		activitySections,
		entityOf,
		hrefOf,
		imageOf,
		nameOf,
		isBrowsableEntity,
		relationsOf,
		typeOf,
		type GuidRow
	} from '#lib/stores/guids.ts';

	import ActionLink from '#lib/components/ActionLink.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import RouteLink from '#lib/components/routeLink.svelte';

	import UserLadder from '#lib/components/ladders/UserLadder.svelte';

	const caller_id = $derived($local.caller_id);

	const user_id = $derived(page.params.user_id ?? '');
	const user_entity = $derived(entityOf(user_id));
	const relatedRows = $derived(
		relationsOf(user_id).filter((row) => row.state !== 'left' && entityOf(row.rk)?.state !== 'archived')
	);
	const reviewTypes = ['ladder', 'comp', 'team', 'group', 'league'];
	const viewingOwnPage = $derived(user_id === caller_id);
	const adminClubs = $derived(viewingOwnPage
		? relatedRows.filter(row => typeOf(row.rk) === 'club' && row.is_admin === true)
		: []);
	const pendingApprovals = $derived([...new Set(adminClubs.flatMap(club =>
		relationsOf(club.rk).map(row => row.rk)
	))]
		.map(id => entityOf(id))
		.filter((row): row is GuidRow => row?.state === 'pending' && reviewTypes.includes(row.pk) &&
			(row.pk !== 'team' || !relationsOf(row.rk).some(link => typeOf(link.rk) === 'group')))
		.sort((first, second) => String(first.name).localeCompare(String(second.name))));
	const pendingCreations = $derived(viewingOwnPage
		? relatedRows
			.filter(row => row.is_admin === true && reviewTypes.includes(typeOf(row.rk)))
			.map(row => entityOf(row.rk))
			.filter((row): row is GuidRow => row?.state === 'pending' && !pendingApprovals.some(item => item.rk === row.rk))
		: []);
	const activeMemberships = $derived(relatedRows.filter((row) => isBrowsableEntity(entityOf(row.rk)))
		.sort((a, b) => nameOf(a.rk).localeCompare(nameOf(b.rk))));
	const groups = $derived(activeMemberships.filter((row) =>
		typeOf(row.rk) === 'group' && (row.is_participant === true || row.state === 'pending')
	));
	const competitions = $derived(activeMemberships.filter((row) =>
		typeOf(row.rk) === 'comp' && (row.is_admin === true || row.state !== 'closed')
	));
	const teams = $derived(activeMemberships.filter((row) => typeOf(row.rk) === 'team'));
	const ladders = $derived(activeMemberships.filter((row) => typeOf(row.rk) === 'ladder'));

	const leagues = $derived(activeMemberships.filter(row => {
		if (typeOf(row.rk) !== 'league') return false;
		if (row.is_participant === true || row.is_admin === true || row.state === 'pending') return true;
		const seasonId = entityOf(row.rk)?.season_id;
		return typeof seasonId === 'string' && entityOf(seasonId)?.state === 'active' &&
			relatedRows.some(link => typeOf(link.rk) === 'match' && entityOf(link.rk)?.season_id === seasonId);
	}));

	const memberships = $derived({ ladder: ladders, league: leagues, comp: competitions, team: teams, group: groups });
	const sections = $derived(activitySections.map(section => ({
		title: section.title,
		memberships: section.types.flatMap(type => memberships[type]),
		requests: section.types.flatMap(type => pendingCreations.filter(entity => entity.pk === type))
	})));
</script>

<div class="page">
	{#if user_entity}
		<EntityHeader entity={user_entity} />
		<MatchRecord parentId={user_id}>
			{#snippet help()}<HelpText topic="feature.user" />{/snippet}
		</MatchRecord>

		{#if pendingApprovals.length}
			<HiddenOptions title="Pending Approval" badge={pendingApprovals.length} />
			<div class="group">
				{#each pendingApprovals as entity (entity.rk)}
					<RouteLink href={hrefOf(entity.rk)} title={entity.name} description={entity.pk}
						image={imageOf(entity.rk)} />
				{/each}
			</div>
		{/if}

		{#each sections as section (section.title)}
			{@const count = section.memberships.length + section.requests.length}
			{#if count}
				<HiddenOptions title={section.title} badge={count} />
			{/if}
			{#each section.requests as entity (entity.rk)}
				<RouteLink href={hrefOf(entity.rk)} title={entity.name} description="pending club approval"
					image={imageOf(entity.rk)} isWhite />
			{/each}
			{#each section.memberships as membership (membership.rk)}
				{@const type = typeOf(membership.rk)}
				{#if type === 'ladder'}
					<UserLadder user={user_entity} ladder={entityOf(membership.rk)!} />
				{:else if type === 'comp'}
					<UserCompetition user={user_entity} competition={membership} />
				{:else if type === 'team'}
					<UserTeam user={user_entity} team={membership} />
				{:else if type === 'league'}
					<UserLeague {membership} userId={user_id} />
				{:else}
					<UserGroup user={user_entity} group={membership} />
				{/if}
			{/each}
		{/each}

		{#if viewingOwnPage && $branding.clubId && !pendingCreations.length && sections.every((section) => !section.memberships.length)}
			<div class="group">
				<RouteLink
					href={hrefOf($branding.clubId)}
					title={$branding.name}
					description="browse"
				/>
			</div>
		{/if}

		<MatchHistory parentId={user_id} />

		{#if viewingOwnPage}
			<HiddenOptions inline title="More Options">
				<ActionLink href={`${hrefOf(user_id)}/edit`} name="profile" />
			</HiddenOptions>
		{/if}
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
