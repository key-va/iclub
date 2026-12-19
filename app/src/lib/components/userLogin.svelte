<script lang="ts">
	import { goto } from '$app/navigation';
	import { requestOtp, verifyOtp, createUser, loginUser } from '#lib/stores/remote.ts';
	import { generateKeyPair, setSession } from '#lib/stores/auth.ts';
	import { hrefOf } from '#lib/stores/guids.ts';
	import { requestPushPermission } from '#lib/stores/push.ts';

	let email = $state('');
	let contact = $state('');
	let challenge = $state('');
	let proof = $state('');
	let otp = $state('');
	let fname = $state('');
	let lname = $state('');
	let creating = $state(false);
	let busy = $state(false);
	let error = $state('');
	const canSubmit = $derived(Boolean(proof) && !busy && (!creating || Boolean(fname.trim() && lname.trim())));
	let verification = 0;

	async function getOtp() {
		const requested = email.trim().toLowerCase();
		if (busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requested)) return;
		contact = '';
		challenge = proof = otp = '';
		verification++;
		busy = true;
		error = '';
		try {
			const { result: data } = await requestOtp(requested);
			if (!data?.challenge) throw new Error('Could not start code verification');
			creating = !data.exists;
			challenge = data.challenge;
			contact = requested;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not request a code';
		} finally {
			busy = false;
		}
	}

	async function checkCode(code: string) {
		otp = code;
		proof = '';
		error = '';
		const revision = ++verification;
		if (!/^\d{6}$/.test(code)) return;
		try {
			const { result: data } = await verifyOtp(contact, challenge, code);
			if (revision === verification) proof = data?.proof ?? '';
		} catch (e) {
			if (revision === verification) error = e instanceof Error ? e.message : 'Could not verify code';
		}
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!canSubmit) return;
		busy = true;
		error = '';
		try {
			requestPushPermission();
			const keys = await generateKeyPair();
			const data = { email: contact, proof, key: keys.publicKey };
			const response = creating
				? await createUser({ ...data, name: `${fname.trim()} ${lname.trim()}` })
				: await loginUser(data);
			if (!response.result?.user_id || !response.result.device_id) throw new Error('The API did not return a device session');
			const { user_id, device_id } = response.result;
			await setSession({ caller_id: user_id, device_id, connect_key: keys.privateKey });
			await goto(hrefOf(user_id), { replaceState: true });
		} catch (e) {
			proof = '';
			error = e instanceof Error ? e.message : 'Could not sign in';
		} finally {
			busy = false;
		}
	}
</script>

{#snippet arrow()}
	<svg class="action-arrow" viewBox="0 0 24 24" width="1rem" height="1rem"
		fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"
		stroke-linejoin="round" aria-hidden="true">
		<path d="M5 12h14M13 5l7 7-7 7" />
	</svg>
{/snippet}

<div class="login">
	<form class="group" onsubmit={(event) => { event.preventDefault(); void getOtp(); }}>
		<div class="row right">
			<input type="email" aria-label="Email" placeholder="email@example.com" autocomplete="email"
				bind:value={email} disabled={busy} oninput={() => {
					verification++;
					contact = challenge = proof = otp = '';
					error = '';
				}} required />
			<button type="submit" aria-label="Request code" disabled={busy}>
				{@render arrow()}
			</button>
		</div>
	</form>

	{#if contact}
		<form novalidate onsubmit={submit}>
			<div class="group">
				{#if creating}
					<div class="row right">
						<input type="text" aria-label="First name" placeholder="First" autocomplete="given-name"
							bind:value={fname} disabled={busy} required />
					</div>
					<div class="row right">
						<input type="text" aria-label="Last name" placeholder="Last" autocomplete="family-name"
							bind:value={lname} disabled={busy} required />
					</div>
				{/if}
				<div class="row right">
					<input type="text" aria-label="Verification code" aria-describedby="otp-instructions" inputmode="numeric" pattern="[0-9]{6}"
						maxlength="6" placeholder="XXXXXX" autocomplete="one-time-code" value={otp}
						disabled={busy} oninput={(event) => checkCode(event.currentTarget.value)} required />
				</div>
				<p id="otp-instructions" class="center">Enter the code sent to your email address</p>
			</div>
			<div class="row right">
				<button type="submit" class:pink={canSubmit} class:grey={!canSubmit} disabled={!canSubmit}>
					<p>{creating ? 'create account' : 'login'}</p>
					{@render arrow()}
				</button>
			</div>
		</form>
	{/if}
	{#if busy}
		<div class="row center" role="status"><p>...loading...</p></div>
	{/if}
	{#if error}
		<div class="row center" role="alert"><p>{error}</p></div>
	{/if}
</div>
