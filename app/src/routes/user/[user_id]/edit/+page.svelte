<script lang="ts">
	import NotFound from '#lib/components/NotFound.svelte';
	import HelpText from '#lib/components/HelpText.svelte';
	import SummaryHelp from '#lib/components/SummaryHelp.svelte';
	import { prepareSquareImage } from '#lib/components/images/prepareSquareImage.ts';
	import ActionConfirmation from '#lib/components/ActionConfirmation.svelte';
	import { requestEmailChangeCode, verifyOtp, updateUser, deleteUser, registeredDevices, revokeOtherDevices } from '#lib/stores/remote.ts';

	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import { clearSession } from '#lib/stores/auth.ts';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { entityOf, imageOf } from '#lib/stores/guids.ts';
	import { local } from '#lib/stores/local.ts';

	import HiddenOptions from '#lib/components/hiddenOptions.svelte';

	const userId = $derived($local.caller_id ?? '');
	const user = $derived(entityOf(userId));

	let name = $state('');
	let email = $state('');
	let phone = $state('');
	let image = $state('');
	let imageError = $state('');
	let fileInput = $state<HTMLInputElement>();

	// Seed the form once the user has loaded, and again if the stored name changes
	$effect(() => {
		name = user?.name ?? '';
	});

	const cleanEmail = $derived(email.trim().toLowerCase());
	let challenge = $state('');
	let proof = $state('');
	let otp = $state('');
	let codeError = $state('');
	let sending = $state(false);
	let revision = 0;

	function resetVerification() {
		revision++;
		challenge = proof = otp = codeError = '';
	}

	async function sendCode() {
		if (!emailValid || sending) return;
		sending = true;
		codeError = '';
		try {
			const { data } = await requestEmailChangeCode(cleanEmail);
			if (!data?.challenge) throw new Error('Could not send code');
			resetVerification();
			challenge = data.challenge;
		} catch (error) {
			codeError = error instanceof Error ? error.message : 'Could not send code';
		} finally {
			sending = false;
		}
	}

	async function checkCode(value: string) {
		otp = value;
		proof = codeError = '';
		const current = ++revision;
		if (!/^\d{6}$/.test(value)) return;
		try {
			const { data } = await verifyOtp(cleanEmail, challenge, value);
			if (current === revision && !sending) proof = data?.proof ?? '';
		} catch (error) {
			if (current === revision)
				codeError = error instanceof Error ? error.message : 'Could not verify code';
		}
	}
	// Phone is stored as digits only, including country code (e.g. 61412345678)
	const cleanPhone = $derived(phone.replace(/[\s\-().+]/g, ''));

	const nameChanged = $derived(
		name.trim() !== '' && name.trim() !== user?.name
	);
	const emailValid = $derived(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail));
	const phoneValid = $derived(/^\d{8,15}$/.test(cleanPhone));
	const emailError = $derived(cleanEmail !== '' && !emailValid);
	const phoneError = $derived(cleanPhone !== '' && !phoneValid);

	const changed = $derived(
		Boolean(user) &&
			!emailError && !sending && (cleanEmail === '' || Boolean(proof)) &&
			!phoneError &&
			(image !== '' ||
				nameChanged ||
				(cleanEmail !== '' && emailValid) ||
				(cleanPhone !== '' && phoneValid))
	);

	const updateData = $derived({
		...(nameChanged ? { name: name.trim() } : {}),
		...(cleanEmail !== '' && proof ? { email: cleanEmail, proof } : {}),
		...(cleanPhone !== '' && phoneValid ? { phone: cleanPhone } : {}),
		...(image !== '' ? { image } : {})
	});

	const changes = $derived(
		Object.keys(updateData).filter((key) => key !== 'proof').map((key) =>
			key === 'image' ? 'profile image' : key
		)
	);

	const updateMessage = $derived(
		`update your ${changes.join(', ').replace(/, ([^,]*)$/, ' and $1')}?`
	);

	// Centre-crop to a square and shrink to a small JPEG so the upload stays well under the API limit
	async function pickImage() {
		const file = fileInput?.files?.[0];

		imageError = '';
		image = '';

		if (!file) return;

		try {
			image = await prepareSquareImage(file);
		} catch {
			imageError = 'that file could not be read as an image';
		}
	}

	function clearForm() {
		email = '';
		resetVerification();
		phone = '';
		image = '';
		if (fileInput) fileInput.value = '';
	}

	async function logout() {
		await clearSession();
		await goto('/login');
	}

	let deviceCount = $state<number>();
	let countFailed = $state(false);

	async function revokeAccess(confirmation?: string) {
		const result = await revokeOtherDevices(confirmation);
		deviceCount = result.data?.count;
		return result;
	}

	onMount(() => {
		if (!$local.caller_id || !$local.device_id)
			return void goto('/login', { replaceState: true });

		registeredDevices()
			.then(({ data }) => { deviceCount = data?.count; })
			.catch(() => { countFailed = true; });
	});
</script>

<div class="page">
	{#if user}
		<EntityHeader
			entity={user}
			image={image || imageOf(user.rk)}
		/>

		<div class="group">
			<div class="row right">
				<input
					type="text"
					placeholder="name"
					autocomplete="name"
					bind:value={name}
				/>
				<button
					class="blue"
					aria-label="image"
					onclick={() => fileInput?.click()}
				>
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
						aria-label="Camera"
					>
						<path d="M2.5 7h4l1.5-3h8l1.5 3h4v13h-19z" />
						<circle cx="12" cy="13.5" r="4" />
					</svg>
				</button>
				<input
					type="file"
					accept="image/*"
					aria-label="profile image"
					hidden
					bind:this={fileInput}
					onchange={pickImage}
				/>
			</div>
			{#if imageError}
				<div class="row right"><p class="error">{imageError}</p></div>
			{/if}


			<div class="row right">
				<input
					type="email"
					inputmode="email"
					placeholder="email@example.com"
					autocomplete="off"
					autocapitalize="none"
					bind:value={email}
					aria-label="New email address"
					disabled={sending}
					oninput={resetVerification}
				/>
				{#if emailValid}
					<button class="blue" disabled={sending} onclick={sendCode}>
						<p>{sending ? 'sending…' : challenge ? 'resend code' : 'send code'}</p>
					</button>
				{/if}
			</div>
			{#if challenge}
				<div class="row right">
					{#if proof}
						<p>email verified</p>
					{:else}
						<input type="text" aria-label="Verification code" inputmode="numeric"
							autocomplete="one-time-code" maxlength="6" placeholder="code sent to new email"
							value={otp} disabled={sending} oninput={(event) => checkCode(event.currentTarget.value)} />
					{/if}
				</div>
			{/if}
			{#if codeError}
				<div class="row right"><p class="error" role="alert">{codeError}</p></div>
			{/if}
			{#if emailError}
				<div class="row right">
					<p class="error">enter a valid email address</p>
				</div>
			{/if}

			<div class="row right">
				<input
					type="tel"
					inputmode="numeric"
					pattern="[0-9]*"
					placeholder="61XXXXXXXXX"
					autocomplete="off"
					bind:value={phone}
				/>
			</div>
			{#if phoneError}
				<div class="row right">
					<p class="error">
						phone must be 8 to 15 digits including country code
					</p>
				</div>
			{/if}
		</div>

		<SummaryHelp>
			{#snippet help()}<HelpText topic="feature.user.edit" />{/snippet}
			{#snippet actions()}
				<ActionConfirmation
					inline
					name="update"
					message={updateMessage}
					otp={cleanEmail ? 'change-email' : undefined}
					target={cleanEmail}
					action={(confirmation) => updateUser(userId, { ...updateData, confirmation })}
					disabled={!changed}
					onsuccess={clearForm}
				/>
			{/snippet}
		</SummaryHelp>

		<HiddenOptions title="Registered Devices" badge={deviceCount ?? (countFailed ? '—' : '…')} />
		<div class="group">
			<ActionConfirmation
				arrow
				name="Revoke Access"
				message="remove all other devices?"
				navigate={false}
				disabled={deviceCount === undefined || deviceCount <= 1}
				otp="revoke-devices"
				action={revokeAccess}
			>
				<p>
					<strong>Revoke Access</strong><br />
					<span class="description row-description">remove all other devices</span>
				</p>
			</ActionConfirmation>
		</div>

		<HiddenOptions inline title="More Options">
			<button class="blue" aria-label="logout" onclick={logout}>
				<p>logout</p>
			</button>
			<ActionConfirmation
				inline
				name="delete"
				message="delete your account? this cannot be undone"
				otp="delete-account"
				action={(confirmation) => deleteUser(userId, confirmation)}
				onsuccess={clearSession}
			/>
		</HiddenOptions>
	{:else}
		<NotFound waitForGraph />
	{/if}
</div>

<style>
	.page {
		width: 100%;
	}
</style>
