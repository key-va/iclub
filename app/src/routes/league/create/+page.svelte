<script lang="ts">
	import { page } from '$app/state';
	import { branding } from '#lib/stores/branding.ts';
	import { createLeague } from '#lib/stores/remote.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import SettingHelp from '#lib/components/SettingHelp.svelte';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import { matchFormatSetting } from '#lib/components/ladders/ladderSettings.ts';

	let name = $state('');
	let format = $state('single_set');
	$effect.pre(() => { name = page.url.searchParams.get('name') ?? ''; });
	const formats = Object.entries(matchFormatSetting.values);
</script>

<div class="page">
	<EntityHeader title="New League" subtitle="league" image={$branding.icon} />
	<SummaryHelp>
		<div class="row right">
			<input aria-label="League name" placeholder="name" maxlength="80" bind:value={name} />
		</div>
		<div class="row right">
			<select aria-label="Match format" bind:value={format}>
				{#each formats as [value, setting] (value)}
					<option {value}>{setting.label}</option>
				{/each}
			</select>
		</div>
		{#snippet help()}
			<HelpText topic="feature.league" />
			<SettingHelp setting="match_format" label="Match format" options={formats.map(([id, setting]) => ({ id, name: setting.label }))} />
		{/snippet}
		{#snippet actions()}
			<ActionConfirmation inline arrow showLabel name="create"
				disabled={!name.trim()} action={() => createLeague(name.trim(), format)} />
		{/snippet}
	</SummaryHelp>
</div>
