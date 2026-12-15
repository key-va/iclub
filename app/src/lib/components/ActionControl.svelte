<script module lang="ts">
	import type { Snippet } from 'svelte';
	import type { ApiResponse, ConfirmationOperation } from '#lib/stores/remote.ts';

	export interface ActionProps {
		name?: string;
		message?: string;
		otp?: ConfirmationOperation;
		target?: string;
		action: (confirmation?: string) => Promise<ApiResponse>;
		disabled?: boolean;
		inline?: boolean;
		tone?: 'blue' | 'green' | 'orange';
		label?: string;
		arrow?: boolean;
		hideArrow?: boolean;
		showLabel?: boolean;
		onsuccess?: (result: ApiResponse) => void | Promise<void>;
		children?: Snippet;
	}
</script>

<script lang="ts">
	import { goto } from '$app/navigation';
	import { cubicIn, cubicOut } from 'svelte/easing';
	import { navigationHref, sendConfirmation, verifyConfirmation } from '#lib/stores/remote.ts';

	let {
		name = 'do action',
		message = 'are you sure?',
		action,
		otp,
		target,
		confirm,
		navigate,
		disabled = false,
		inline = false,
		tone,
		label,
		arrow = false,
		hideArrow = false,
		showLabel = false,
		onsuccess,
		children
	}: ActionProps & { confirm: boolean; navigate: boolean } = $props();

	let isExpanded = $state(false);
	let isBusy = $state(false);
	let isError = $state(false);
	let shown = $state('');
	let triggerButton: HTMLButtonElement;

	let originX = $state(0);
	let originY = $state(0);

	let code = $state('');
	let challenge = $state('');
	let proof = $state('');
	let sending = $state(false);
	let notice = $state('');
	let revision = 0;

	function resetCode() {
		revision++;
		sending = false;
		code = challenge = proof = notice = '';
	}

	async function sendCode() {
		if (!otp || sending) return;
		const current = ++revision;
		sending = true;
		notice = '';
		try {
			const { data } = await sendConfirmation(otp, target);
			if (current !== revision) return;
			if (!data?.challenge) throw new Error('Could not send code');
			challenge = data.challenge;
			code = proof = '';
		} catch (error) {
			if (current === revision) notice = error instanceof Error ? error.message : 'Could not send code';
		} finally {
			if (current === revision) sending = false;
		}
	}

	async function checkCode(value: string) {
		if (!otp || sending) return;
		const current = ++revision;
		code = value;
		proof = notice = '';
		if (!/^\d{6}$/.test(value)) return;
		try {
			const { data } = await verifyConfirmation(otp, target, challenge, value);
			if (current === revision) proof = data?.proof ?? '';
		} catch (error) {
			if (current === revision) notice = error instanceof Error ? error.message : 'Could not verify code';
		}
	}

	function start(event: MouseEvent) {
		if (disabled || isBusy || isExpanded) return;
		completed = null;
		if (confirm) retryAction = undefined;
		originX = event.clientX;
		originY = event.clientY;
		shown = message;
		isError = false;
		triggerButton?.dispatchEvent(
			new CustomEvent('api-action-state', { bubbles: true, detail: true })
		);

		// Quick options can display failures in their own row.
		if (confirm) {
			isExpanded = true;
			if (otp) void sendCode();
		} else execute();
	}

	function close() {
		resetCode();
		isExpanded = false;
		isBusy = false;
		isError = false;
		triggerButton?.dispatchEvent(
			new CustomEvent('api-action-state', { bubbles: true, detail: false })
		);
	}

	function radiusFrom(x: number, y: number) {
		return Math.hypot(
			Math.max(x, window.innerWidth - x),
			Math.max(y, window.innerHeight - y)
		);
	}

	function wipeIn(
		_node: Element,
		{ x, y, duration = 350 }: { x: number; y: number; duration?: number }
	) {
		const radius = radiusFrom(x, y);

		return {
			duration,
			easing: cubicIn,
			css: (t: number) => `clip-path: circle(${t * radius}px at ${x}px ${y}px);`
		};
	}

	function wipeOut(_node: Element, { duration = 300 }: { duration?: number }) {
		return {
			duration,
			easing: cubicOut,
			css: (t: number) => `clip-path: inset(0 0 0 ${(1 - t) * 100}%);`
		};
	}

	// white edge that rides the clip-path: a growing ring in, a sweeping line out
	function edgeIn(
		_node: Element,
		{ x, y, duration = 350 }: { x: number; y: number; duration?: number }
	) {
		const radius = radiusFrom(x, y);

		return {
			duration,
			easing: cubicIn,
			css: (t: number) =>
				`opacity: 1; left: ${x}px; top: ${y}px; width: ${t * radius * 2}px; height: ${t * radius * 2}px; border-radius: 50%; transform: translate(-50%, -50%);`
		};
	}

	function edgeOut(_node: Element, { duration = 300 }: { duration?: number }) {
		return {
			duration,
			easing: cubicOut,
			css: (t: number) =>
				`opacity: 1; left: ${(1 - t) * 100}%; top: 50%; width: 0; height: 100vh; border-radius: 0; transform: translate(-1px, -50%);`
		};
	}

	// Retain successful work when a callback/navigation fails, so retry never
	// submits the mutation twice. Remote refresh failures provide their own retry.
	let completed = $state<ApiResponse | null>(null);
	let retryAction = $state<(() => Promise<ApiResponse>) | undefined>();

	async function execute() {
		if (isBusy || disabled || (otp && !proof && !completed && !retryAction)) return;
		isBusy = true;
		isError = false;
		shown = '...this may take a moment...';
		if (!confirm)
			triggerButton?.dispatchEvent(new CustomEvent('api-action-busy', { bubbles: true, detail: true }));

		try {
			const result = completed ?? (await (retryAction ? retryAction() : otp ? action(proof) : action()));
			completed = result;
			retryAction = undefined;
			if (!result.success) throw new Error(result.message || 'action failed');
			if (navigate && !result.subject)
				throw new Error(
					'The action response did not include a navigation subject.'
				);
			await onsuccess?.(result);
			if (navigate) await goto(navigationHref(result.subject!));
			close();
		} catch (error) {
			if (
				error instanceof Error &&
				'retry' in error &&
				typeof error.retry === 'function'
			) {
				retryAction = error.retry as () => Promise<ApiResponse>;
			}
			if (!confirm && triggerButton && !triggerButton.dispatchEvent(
				new CustomEvent('api-action-error', { bubbles: true, cancelable: true })
			)) {
				close();
				return;
			}
			shown = error instanceof Error ? error.message : 'action failed';
			isError = true;
			isBusy = false;
			isExpanded = true;
		} finally {
			if (!confirm)
				triggerButton?.dispatchEvent(new CustomEvent('api-action-busy', { bubbles: true, detail: false }));
		}
	}
</script>

{#snippet trigger()}
	<button
		bind:this={triggerButton}
		class={disabled ? 'grey' : confirm ? 'pink' : 'blue'}
		class:green={!disabled && !confirm && tone === 'green'}
		class:orange={!disabled && !confirm && tone === 'orange'}
		aria-label={label ?? name}
		aria-busy={isBusy}
		disabled={disabled || isBusy || isExpanded}
		onclick={start}
	>
		{#if !arrow || showLabel || (!confirm && inline)}<p>{name}</p>{/if}
		{#if !hideArrow && (confirm || (!inline && arrow))}
			<svg
				class="action-arrow"
				aria-hidden="true"
				viewBox="0 0 24 24"
				width="1rem"
				height="1rem"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				{#if !confirm && isBusy}
					<path d="M6 3h12M6 21h12M7 3v4l5 5-5 5v4M17 3v4l-5 5 5 5v4" />
				{:else}
					<path d="M5 12h14M13 5l7 7-7 7" />
				{/if}
			</svg>
		{/if}
	</button>
{/snippet}

{#if inline}
	{@render trigger()}
{:else}
	<div class="row right action-row">
		{@render children?.()}
		{@render trigger()}
	</div>
{/if}

{#if isExpanded}
	<div
		class="edge"
		aria-hidden="true"
		in:edgeIn={{ x: originX, y: originY, duration: 400 }}
		out:edgeOut={{ duration: 300 }}
	></div>
	<div
		class="expanded"
		class:with-code={Boolean(otp)}
		role="dialog"
		aria-modal="true"
		aria-label={isError ? 'Action error' : 'Confirm action'}
		tabindex="-1"
		in:wipeIn={{ x: originX, y: originY, duration: 400 }}
		out:wipeOut={{ duration: 300 }}
	>
		<div class="confirmation">
			<div class="row center">
				<p><strong>{shown}</strong></p>
			</div>
			{#if otp && !isError && !isBusy}
				<div class="code-entry">
					{#if sending}
						<p role="status">Sending a code to your registered email address…</p>
					{:else if proof}
						<p role="status">Code verified</p>
					{:else}
						{#if challenge}
							<p>A code has been sent to your registered email address.</p>
							<input type="text" aria-label="Verification code" inputmode="numeric"
								autocomplete="one-time-code" maxlength="6" placeholder="XXXXXX"
								value={code} oninput={(event) => checkCode(event.currentTarget.value)} />
						{/if}
						{#if notice}<p role="alert">{notice}</p>{/if}
						<button class="blue" onclick={sendCode}><p>{challenge ? 'resend code' : 'try again'}</p></button>
					{/if}
				</div>
			{/if}
		</div>

		{#if isError}
			<div class="row center">
				{#if retryAction || completed}
					<button
						class={confirm ? 'pink' : 'blue'}
						aria-label="retry"
						{disabled}
						onclick={execute}
					>
						<p>retry</p>
					</button>
				{/if}
				<button class="blue" aria-label="okay" onclick={close}>
					<p>okay</p>
				</button>
			</div>
		{:else if !isBusy}
			<div class="row center">
				<button class={otp && !proof ? 'grey' : 'pink'} aria-label={name}
					disabled={disabled || Boolean(otp && !proof)} onclick={execute}>
					<p>yes, go ahead</p>
				</button>
				<button class="blue" aria-label="cancel" onclick={close}>
					<p>cancel</p>
				</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.edge {
		position: fixed;
		box-sizing: border-box;
		border: solid 2px white;
		opacity: 0;
		pointer-events: none;
		z-index: 11;
	}
	.expanded {
		position: fixed;
		inset: 0;
		width: 100vw;
		height: 100vh;
		background: var(--brand-foreground, #ff1493);
		color: white;
		z-index: 10;
		overflow: hidden;
	}

	.with-code {
		overflow-y: auto;
		height: 100dvh;
	}
	.with-code .confirmation {
		margin-top: min(15dvh, 5rem);
	}
	.code-entry {
		display: grid;
		justify-items: center;
		text-align: center;
		gap: 0.75rem;
		margin: 0.75rem auto;
	}
	.code-entry input {
		width: 9rem;
		text-align: center;
		letter-spacing: 0.25em;
	}

	.confirmation {
		border-bottom: solid 2px white;
		padding: 0.5rem;
		margin: 1rem 0;
		margin-top: 50%;
	}

</style>
