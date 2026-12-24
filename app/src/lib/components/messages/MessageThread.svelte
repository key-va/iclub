<script lang="ts">
	import { sendOrRunCommand, type BotCommands } from './botCommands.ts';
	import type { Snippet } from 'svelte';
	import { local } from '#lib/stores/local.ts';
	import {
		guids,
		relationsOf,
		typeOf,
		entityOf,
		nameOf,
		hrefOf,
		imageOf
	} from '#lib/stores/guids.ts';
	import { createMessage, type ApiResponse } from '#lib/stores/remote.ts';
	import RouteLink from '../routeLink.svelte';
	import HiddenOptions from '../hiddenOptions.svelte';
	import ActionQuick from '../ActionQuick.svelte';
	let { parentId, showTime = false, hideHeading = false, children, courtMode = false, courtHint = false, text = $bindable(''), commands = {} }: {
		parentId: string; showTime?: boolean; hideHeading?: boolean; children?: Snippet;
		courtMode?: boolean; courtHint?: boolean; text?: string;
		commands?: BotCommands<ApiResponse>;
	} = $props();
	const bot = $derived(courtHint ? $guids.items.find(row => row.pk === 'bot') : undefined);
	const relatedRows = $derived(relationsOf(parentId));
	const messages = $derived(
		relatedRows
			.filter((row) => typeOf(row.rk) === 'message' && entityOf(row.rk))
			.sort((a, b) => a.rk.localeCompare(b.rk))
	);
	const searching = $derived(courtMode && text.trimStart().startsWith('#'));
	const valid = $derived(text.trim() !== '' && !/[\p{C}]/u.test(text));
	const senderOf = (id: string) =>
		relationsOf(id).find((row) => row.role === 'sender');
	function sentAt(id: string) {
		const parts = id.match(/_(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})_/);
		if (!parts) return '';
		const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
		return new Date(
			Date.UTC(year, month - 1, day, hour, minute, second)
		).toLocaleString(undefined, {
			hour: '2-digit',
			minute: '2-digit',
			day: 'numeric',
			month: 'numeric',
			year: '2-digit'
		});
	}
</script>

{#snippet heading()}
	<HiddenOptions title="Messages" badge={messages.length} />
{/snippet}
{#if !hideHeading && typeOf(parentId) === 'group'}{@render heading()}{/if}
<div class="group">
	{#if !hideHeading && typeOf(parentId) !== 'group'}{@render heading()}{/if}
	{#each messages as message (message.rk)}
		{@const sender = senderOf(message.rk)}
		<RouteLink
			href={hrefOf(sender?.rk ?? '')}
			title={sender ? nameOf(sender.rk) : 'Someone'}
			image={imageOf(sender?.rk ?? '')}
			description={showTime ? sentAt(message.rk) : ''}
		/>
		<div class="row right message"><p>{nameOf(message.rk)}</p></div>
	{/each}
	{#if $local.caller_id}
		{#if courtHint}
			{#if bot}
				<RouteLink href={hrefOf(bot.rk)} title={bot.name || 'Bot'} image={imageOf(bot.rk)} description="court booking tip" />
			{:else}
				<div class="row right"><p><strong>Bot</strong><br /><span class="description row-description">court booking tip</span></p></div>
			{/if}
			<div class="row right message"><p>Try typing # tomorrow 6pm in the message box to check court availability</p></div>
		{/if}
		<ActionQuick
			name={searching ? 'Clear court search' : 'send'}
			onclear={searching ? () => { text = ''; } : undefined}
			arrow
			action={() => sendOrRunCommand<ApiResponse>(text, commands, message => createMessage(parentId, message))}
			disabled={!valid}
			onsuccess={() => {
				text = '';
			}}
		>
			<input
				type="text"
				aria-label={searching ? "Court search" : "message"}
				placeholder="message"
				maxlength="500"
				autocomplete="off"
				bind:value={text}
			/>
		</ActionQuick>
	{:else}
		<RouteLink href="/login" title="Log in to send a message" />
	{/if}
	{@render children?.()}
</div>

<style>
	.message p {
		padding: 0 2em 1em;
		overflow-wrap: anywhere;
	}
</style>
