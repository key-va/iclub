<script lang="ts">
	import SettingHelp from '#lib/components/SettingHelp.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import PageActions from '#lib/components/PageActions.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';

	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { entityOf, relationsOf, imageOf } from '#lib/stores/guids.ts';
	import { goto } from '$app/navigation';
	import { local } from '#lib/stores/local.ts';
	import { branding } from '#lib/stores/branding.ts';
	import { getTeamOptions, createTeam } from '#lib/stores/remote.ts';

	import EntityHeader from '#lib/components/EntityHeader.svelte';
	type Option = { id: string; name: string };
	const groupId = $derived(page.url.searchParams.get('group_id') ?? '');
	const group = $derived(entityOf(groupId));
	const canImport = $derived(group?.state === 'active' &&
		relationsOf(groupId).some(row => row.rk === $local.caller_id && row.is_admin === true && row.state !== 'left'));
	let minToField = $state<number | undefined>();
	const validMinimum = $derived(minToField === undefined || (Number.isSafeInteger(minToField) && minToField >= 1));
	let association = $state('');
	let roundCount = $state<number | undefined>();
	const manual = $derived(association === 'none');
	const validRounds = $derived(typeof roundCount === 'number' &&
		Number.isSafeInteger(roundCount) && roundCount >= 1 && roundCount <= 100);
	const associations = [{ id: 'brta', name: 'BRTA' }, { id: 'none', name: 'None' }];
	let competition = $state('');
	let section = $state('');
	let team = $state('');
	let competitions = $state<Option[]>([]);
	let sections = $state<Option[]>([]);
	let teams = $state<Option[]>([]);
	const teamName = $derived(teams.find((option) => option.id === team)?.name);
	let loading = $state(false);
	let error = $state('');
	let sequence = 0;
	let showHelp = $state(false);
	async function load(level: 'association' | 'competition' | 'section') {
		const current = ++sequence;
		error = '';
		if (level === 'association') {
			competition = '';
			competitions = [];
		}
		if (level !== 'section') {
			section = '';
			sections = [];
		}
		team = '';
		teams = [];
		if (
			(!association || association === 'none') ||
			(level === 'competition' && !competition) ||
			(level === 'section' && !section)
		) {
			loading = false;
			return;
		}
		loading = true;
		try {
			const response = await getTeamOptions({
				...(association ? { association } : {}),
				...(competition ? { competition } : {}),
				...(section ? { section } : {})
			});
			if (current !== sequence) return;
			if (response.result?.kind === 'competitions')
				competitions = response.result.options;
			else if (response.result?.kind === 'sections')
				sections = response.result.options;
			else if (response.result?.kind === 'teams') teams = response.result.options;
		} catch (e) {
			if (current === sequence)
				error = e instanceof Error ? e.message : 'Options could not be loaded';
		} finally {
			if (current === sequence) loading = false;
		}
	}
	onMount(() => {
		if (!$local.caller_id) void goto('/login', { replaceState: true });
	});
</script>

<div class="page">
	<EntityHeader
		title="Import a Team"
		subtitle={$branding.name}
		image={group ? imageOf(group.rk) : $branding.icon}
		truncate={false}
	/>
	{#if !$branding.clubId}<div class="row right">
			<p>Open your club website to request a team.</p>
		</div>{/if}
	<div class="group">
		<div class="row right">
			<select
				aria-label="Association"
				bind:value={association}
				onchange={() => load('association')}
			>
				<option value="">Select association</option>
				{#each associations as option (option.id)}
					<option value={option.id}>{option.name}</option>
				{/each}
			</select>
		</div>
		{#if showHelp}
			<HelpText topic="feature.team" />
			<SettingHelp setting="association" label="association" options={associations} />
		{/if}
		{#if association && !manual}<div class="row right">
				<select
					aria-label="Competition and season"
					bind:value={competition}
					disabled={loading}
					onchange={() => load('competition')}
				>
					<option value="">
						Select competition and season
					</option>{#each competitions as option}<option value={option.id}>
							{option.name}
						</option>{/each}
				</select>
			</div>
			{#if showHelp}
				<SettingHelp setting="competition" label="competition and season" options={competitions} />
				<SettingHelp setting="season" label="season" />
			{/if}
		{/if}
		{#if competition}<div class="row right">
				<select
					aria-label="Section"
					bind:value={section}
					disabled={loading}
					onchange={() => load('section')}
				>
					<option value="">
						Select section
					</option>{#each sections as option}<option value={option.id}>
							{option.name}
						</option>{/each}
				</select>
			</div>
			{#if showHelp}
				<SettingHelp setting="section" label="section" options={sections} />
			{/if}
		{/if}
		{#if section}<div class="row right">
				<select aria-label="Team" bind:value={team} disabled={loading}>
					<option value="">Select team</option>{#each teams as option}<option
							value={option.id}
						>
							{option.name}
						</option>{/each}
				</select>
			</div>
			{#if showHelp}
				<SettingHelp setting="team" label="team" options={teams} />
			{/if}
		{/if}
		{#if manual}
			<div class="row right">
				<input
					type="number"
					inputmode="numeric"
					placeholder="Number of rounds"
					aria-label="Number of rounds"
					min="1"
					max="100"
					step="1"
					bind:value={roundCount}
				/>
			</div>
		{/if}
		{#if manual || team}
		<div class="row right">
			<input
				type="number"
				inputmode="numeric"
				placeholder="Minimum to field (4)"
				aria-label="Minimum to field"
				min="1"
				step="1"
				bind:value={minToField}
			/>
		</div>
		{#if showHelp}<SettingHelp setting="team.min_to_field" label="Minimum to field" />{/if}
		{/if}
		{#if loading}<div class="row right">
				<p role="status">Loading options…</p>
			</div>{/if}
		{#if error}<div class="row right">
				<p role="alert">{error}</p>
				<button
					class="blue"
					onclick={() =>
						load(
							section ? 'section' : competition ? 'competition' : 'association'
						)}
				>
					Retry
				</button>
			</div>{/if}
	</div>
	<PageActions open={showHelp} onclick={() => (showHelp = !showHelp)}>
		<ActionConfirmation
			inline
			name={manual ? 'create team' : 'import team'}
			message={manual
				? `Create ${roundCount} rounds for ${group?.name}?`
				: `Import ${teamName}?`}
			action={() =>
				createTeam({
					group_id: groupId,
					association,
					...(manual ? { round_count: roundCount } : { competition, section, team }),
					min_to_field: minToField,
				})}
			disabled={!canImport || (manual ? !validRounds : !team) || !validMinimum || loading || !$branding.clubId}
		/>
	</PageActions>
</div>

<style>
	.page {
		width: 100%;
	}
</style>
