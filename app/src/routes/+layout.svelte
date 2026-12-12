<script lang="ts">
	import { loadAbout } from '#lib/stores/club.ts';
	import { page } from '$app/state';
	import { branding } from '#lib/stores/branding.ts';
	import '#lib/style.css';
	import { onMount, tick } from 'svelte';
	import { beforeNavigate, goto, onNavigate } from '$app/navigation';
	import { API_URL } from '#lib/config.ts';
	import { guids, nameOf, hrefOf, imageOf } from '#lib/stores/guids.ts';
	import { local, restoreLocalData } from '#lib/stores/local.ts';
	import { startPush } from '#lib/stores/push.ts';
	import EntityHeader from '#lib/components/EntityHeader.svelte';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	let version = $state<string | null>(null);
	let aboutPending = $state(true);
	let sessionPending = $state(true);
	let startupPending = $state(true);

	const appOrigin = window.location.origin;
	const manifestUrl = $derived(
		$branding.clubId
			? `${API_URL}/system/manifest?origin=${encodeURIComponent(appOrigin)}`
			: '/manifest.webmanifest'
	);
	const themeReady = $derived(!aboutPending && Boolean($branding.clubId));
	const pageBackground = $derived(themeReady ? $branding.background : '#FFFFFF');
	$effect(() => {
		document.documentElement.style.setProperty('--page-background', pageBackground);
		document.documentElement.style.setProperty('--page-text', themeReady ? 'whitesmoke' : '#0d0d0d');
		document.documentElement.style.setProperty('--footer-text', themeReady ? '#e6e6e6' : '#0d0d0d');
		document.documentElement.style.setProperty(
			'--brand-foreground',
			$branding.foreground
		);
		document.documentElement.style.setProperty(
			'--brand-background',
			$branding.background
		);
		document.documentElement.style.setProperty(
			'--brand-foreground-text',
			$branding.foregroundText
		);
		document.documentElement.style.setProperty(
			'--brand-background-text',
			$branding.backgroundText
		);
	});

	const callerId = $derived($local.caller_id);
	const isLoggedIn = $derived(Boolean($local.caller_id && $local.device_id && $local.connect_key));
	const clubHref = $derived($branding.clubId ? hrefOf($branding.clubId) : null);
	const isClubPage = $derived(Boolean(clubHref && page.url.pathname === clubHref));
	const homeHref = $derived(
		isLoggedIn && callerId ? hrefOf(callerId) : '/login'
	);

	$effect(() => {
		if (aboutPending || sessionPending) return;
		if (page.url.pathname === '/' || (!isLoggedIn && !isClubPage && page.url.pathname !== '/login'))
			void goto(homeHref, { replaceState: true });
	});

	let originX = innerWidth;
	let originY = innerHeight;

	let wipeLayer: HTMLDivElement;
	let wipeShape: HTMLDivElement;
	let wipe: Animation | undefined;
	let fade: Animation | undefined;
	let revealFrame = 0;
	let startupWipeStarted = false;

	function clearWipe() {
		cancelAnimationFrame(revealFrame);
		fade?.cancel();
		wipe?.cancel();
		fade = wipe = undefined;
		wipeLayer.hidden = true;
	}

	function startWipe(x: number, y: number, sweep = false) {
		clearWipe();
		const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 1;
		wipeLayer.hidden = false;
		wipeShape.classList.toggle('sweep', sweep);
		wipeShape.style.setProperty('--wipe-x', `${x - radius}px`);
		wipeShape.style.setProperty('--wipe-y', `${y - radius}px`);
		wipeShape.style.setProperty('--wipe-diameter', `${radius * 2}px`);

		const animation = wipeShape.animate(
			{ transform: [sweep ? 'scaleX(0)' : 'scale(0)', 'none'] },
			{ duration: 400, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' }
		);
		wipe = animation;
		return animation;
	}

	function revealPage(animation: Animation) {
		if (wipe !== animation) return;
		revealFrame = requestAnimationFrame(() => {
			const reveal = wipeLayer.animate({ opacity: [1, 0] }, { duration: 300, fill: 'forwards' });
			fade = reveal;
			void reveal.finished.then(() => {
				if (fade === reveal) clearWipe();
			}, () => {});
		});
	}

	async function revealStartup() {
		if (startupWipeStarted) return;
		startupWipeStarted = true;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches || !wipeShape?.animate) {
			startupPending = false;
			return;
		}
		const animation = startWipe(innerWidth / 2, 0);
		try {
			await animation.finished;
		} catch {
			if (wipe === animation) clearWipe();
		}
		startupPending = false;
		await tick();
		revealPage(animation);
	}

	$effect(() => {
		if (startupPending && !aboutPending && !sessionPending && page.url.pathname !== '/' &&
			(isLoggedIn || isClubPage || page.url.pathname === '/login')) void revealStartup();
	});

	beforeNavigate((navigation) => {
		const from = navigation.from?.url;
		const to = navigation.to?.url;
		if (startupPending || navigation.willUnload || navigation.shallow || !from || !to ||
			from.pathname === '/' || (from.pathname === to.pathname && from.search === to.search) ||
			matchMedia('(prefers-reduced-motion: reduce)').matches)
			return;

		const sweep = navigation.type === 'popstate';
		const event = navigation.type === 'link' ? navigation.event : undefined;
		const pointer = event instanceof MouseEvent && event.detail > 0 ? event : undefined;
		const x = pointer?.clientX ?? originX;
		const y = pointer?.clientY ?? originY;
		const animation = startWipe(x, y, sweep);
		void navigation.complete.catch(() => {
			if (wipe === animation) clearWipe();
		});
	});

	onNavigate(async () => {
		const animation = wipe;
		if (!animation || fade) return;
		try {
			// Let the route load during the wipe, then render behind the white overlay.
			await animation.finished;
		} catch {
			return;
		}
		return () => revealPage(animation);
	});

	onMount(() => {
		void restoreLocalData()
			.catch(error => console.error('[session] could not restore device identity', error))
			.finally(() => { sessionPending = false; });
		loadAbout()
			.then((result) => {
				version = result.version ?? null;
			})
			.catch((error) =>
				console.error('[about] could not load app configuration', error)
			)
			.finally(() => { aboutPending = false; });

		const track = (e: PointerEvent) => {
			originX = e.clientX;
			originY = e.clientY;
		};
		addEventListener('pointerdown', track, true);

		const stopSession = local.subscribe((identity) => {
			guids.reset();
			if (!identity.caller_id || !identity.device_id || !identity.connect_key) return;
			void guids.load().catch((error) => console.error('[guids] initial load failed', error));
			guids.startAutoRefresh(15_000);
		});

		const stopPush = startPush();

		return () => {
			removeEventListener('pointerdown', track, true);
			clearWipe();
			stopSession();
			guids.reset();
			stopPush();
		};
	});

	function back() {
		if (history.length > 1) history.back();
		else goto('/');
	}
</script>

<svelte:head>
	<title>{$branding.name}</title>
	<link rel="manifest" href={manifestUrl} />
	<meta name="theme-color" content={pageBackground} />
	<link rel="apple-touch-icon" href={$branding.appleIcon} />
	<link
		rel="icon"
		type={$branding.clubId ? 'image/jpeg' : 'image/png'}
		href={$branding.clubId ? $branding.icon : '/favicons/favicon-32.png'}
	/>
</svelte:head>

<div class="navigation-wipe" bind:this={wipeLayer} hidden aria-hidden="true">
	<div class="navigation-wipe-shape" bind:this={wipeShape}></div>
</div>

{#if clubHref}
<div class="fixed-top">
	<div class="row right">
		<a class="button" href={clubHref} aria-label="Club">
			<button aria-label="Club">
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
					aria-label="Club"
				>
					<line x1="4" y1="5" x2="20" y2="5" />
					<line x1="4" y1="12" x2="20" y2="12" />
					<line x1="4" y1="19" x2="20" y2="19" />
				</svg>
			</button>
		</a>
	</div>
</div>

{/if}

<div class="slot">
	{#if startupPending}
		<div role="status"><EntityHeader title="Loading" subtitle="please wait" /></div>
	{:else if isLoggedIn || isClubPage || page.url.pathname === '/login'}
		{@render children()}
	{/if}
</div>

<div class="footer">
	<div class="row left">
		<p class="truncate">
			<strong>Intra Club</strong>{#if version}<br />v{version}{/if}
		</p>
	</div>
</div>

<div class="fixed-bottom">
	<div class="row right">
		<button aria-label="Go back" onclick={back}>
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
				aria-label="Back"
			>
				<path d="M19 12H5M11 5l-7 7 7 7" />
			</svg>
			<p>back</p>
		</button>
		<div class="right">
			<a class="button" href={homeHref} aria-label="home">
				{#if isLoggedIn && callerId}
					<button
						style="background-image: url('{imageOf(callerId)}');"
						aria-label={nameOf(callerId)}
					></button>
				{:else}
					<button aria-label="home">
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
							aria-label="Home"
						>
							<path d="M3 10L12 3l9 7" />
							<path d="M5 10v10h14V10z" />
						</svg>
					</button>
				{/if}
			</a>
		</div>
	</div>
</div>

<style>
	.footer {
		width: 100%;
		min-height: 5rem;
		display: flex;
		background: var(--page-background, white);
		color: var(--footer-text, #0d0d0d);
	}

	.fixed-top,
	.fixed-bottom {
		position: fixed;
		right: 0;
		display: flex;
		color: #e6e6e6;
		height: 5rem;
		z-index: 9;
	}

	.fixed-top {
		top: 0;
	}

	.fixed-bottom {
		bottom: 0;
	}
</style>
