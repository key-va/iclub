<script lang="ts">
	import { page } from '$app/state';
	import { branding } from '#lib/stores/branding.ts';
	import { createLeague } from '#lib/stores/remote.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import PageActions from '#lib/components/PageActions.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import SettingHelp from '#lib/components/SettingHelp.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import { matchFormatSetting } from '#lib/components/ladders/ladderSettings.ts';

	let name = $state('');
	let format = $state('single_set');
	let showHelp = $state(false);
	$effect.pre(() => { name = page.url.searchParams.get('name') ?? ''; });
	const formats = Object.entries(matchFormatSetting.values);
</script>

<div class="page">
	<EntityHeader title="New League" subtitle="league" image={$branding.icon} />
	<div class="group">
		<div class="row right">
			<input aria-label="League name" placeholder="name" maxlength="80" bind:value={name} />
		</div>
		{#if showHelp}
			<HelpText topic="feature.league" />
			<SettingHelp setting="name" label="name" />
		{/if}
		<div class="row right">
			<select aria-label="Match format" bind:value={format}>
				{#each formats as [value, setting] (value)}
					<option {value}>{setting.label}</option>
				{/each}
			</select>
		</div>
		{#if showHelp}
			<SettingHelp setting="match_format" label="Match format" options={formats.map(([id, setting]) => ({ id, name: setting.label }))} />
		{/if}
	</div>
	<PageActions open={showHelp} onclick={() => (showHelp = !showHelp)}>
		<ActionConfirmation inline arrow showLabel name="create" message={`create the league ${name.trim()}?`}
			disabled={!name.trim() || !$branding.clubId} action={() => createLeague(name.trim(), format)} />
	</PageActions>
</div>
