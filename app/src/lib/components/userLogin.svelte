<script lang="ts">
	import { goto } from '$app/navigation';
	import { requestOtp, verifyOtp, createUser, loginUser } from '#lib/stores/remote.ts';
	import { generateKeyPair, setSession } from '#lib/stores/auth.ts';
	import { guids, hrefOf } from '#lib/stores/guids.ts';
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
	let verifying = $state(false);
	let error = $state('');
	let verification = 0;

	async function getOtp() {
		const requested = email.trim().toLowerCase();
		if (busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requested)) return;
		contact = '';
		challenge = proof = otp = '';
		verification++;
		verifying = false;
		busy = true;
		error = '';
		try {
			const { data } = await requestOtp(requested);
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
		verifying = /^\d{6}$/.test(code);
		if (!verifying) return;
		try {
			const { data } = await verifyOtp(contact, challenge, code);
			if (revision === verification) proof = data?.proof ?? '';
		} catch (e) {
			if (revision === verification) error = e instanceof Error ? e.message : 'Could not verify code';
		} finally {
			if (revision === verification) verifying = false;
		}
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!proof || busy || (creating && (!fname.trim() || !lname.trim()))) return;
		busy = true;
		error = '';
		try {
			requestPushPermission();
			const keys = await generateKeyPair();
			const data = { email: contact, proof, key: keys.publicKey };
			const result = creating
				? await createUser({ ...data, name: `${fname.trim()} ${lname.trim()}` })
				: await loginUser(data);
			if (!result.data?.user_id || !result.data.device_id) throw new Error('The API did not return a device session');
			const { user_id, device_id } = result.data;
			setSession({ caller_id: user_id, device_id, connect_key: keys.privateKey });
			await guids.refresh().catch((error) => console.error('[guids] post-login refresh failed', error));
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
					verifying = false;
					error = '';
				}} required />
			<button type="submit" aria-label="Request code" disabled={busy}>
				{@render arrow()}
			</button>
		</div>
	</form>

	{#if contact}
		<form onsubmit={submit}>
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
					<input type="text" aria-label="Verification code" inputmode="numeric" pattern="[0-9]{6}"
						maxlength="6" placeholder="XXXXXX" autocomplete="one-time-code" value={otp}
						disabled={busy} oninput={(event) => checkCode(event.currentTarget.value)} required />
				</div>
			</div>
			<div class="row right">
				<button type="submit" disabled={busy || !proof || (creating && (!fname.trim() || !lname.trim()))}>
					<p>{creating ? 'create account' : 'login'}</p>
					{@render arrow()}
				</button>
			</div>
		</form>
	{/if}
	{#if busy || verifying}
		<div class="row center" role="status"><p>{verifying ? 'checking code…' : 'loading…'}</p></div>
	{/if}
	{#if error}
		<div class="row center" role="alert"><p>{error}</p></div>
	{/if}
</div>
