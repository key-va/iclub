<script lang="ts">
	import { onMount } from 'svelte';
	import HelpInlineText from '#lib/components/HelpInlineText.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import HiddenOptions from '#lib/components/hiddenOptions.svelte';
	import { helpStrings, loadHelpStrings } from '#lib/stores/helpStrings.ts';

	const features = [
		{ title: 'Users', topic: 'feature.user' },
		{ title: 'Ladders', topic: 'feature.ladder' },
		{ title: 'Comps', topic: 'feature.comp' },
		{ title: 'Teams', topic: 'feature.team' },
		{ title: 'Groups', topic: 'feature.group' },
		{ title: 'Rounds', topic: 'feature.round' },
		{ title: 'Matches', topic: 'feature.match' }
	];

	onMount(() => { void loadHelpStrings(); });
</script>

<HelpText topic="feature.about"
	fallback="Intra Club helps you manage and participate in ladders, competitions, teams and groups" />

{#if $helpStrings.status === 'ready'}
	<div>
		{#each features as { title, topic } (topic)}
			{@const short = $helpStrings.strings[topic]}
			{@const long = $helpStrings.strings[`${topic}.long`]}
			{@const paragraphs = Array.isArray(long) ? long.filter((paragraph) => paragraph.trim()) : []}
			{#snippet belowRow()}
				{#if typeof short === 'string' && short.trim()}
					<p class="info feature-intro"><HelpInlineText text={short} /></p>
				{/if}
			{/snippet}
			{#if paragraphs.length}
				<HiddenOptions {title} {belowRow} helpIcon>
					<HelpText {topic} longOnly />
				</HiddenOptions>
			{:else}
				<HiddenOptions {title} {belowRow} />
			{/if}
		{/each}
	</div>
{:else if $helpStrings.status === 'error'}
	<div><p class="info" role="status">Help is unavailable.</p></div>
{:else}
	<div><p class="info" role="status">Loading help…</p></div>
{/if}

<style>
	.feature-intro { padding: 0.5em 2em; }
</style>
