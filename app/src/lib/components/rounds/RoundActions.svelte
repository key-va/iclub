<script lang="ts">
	import ActionConfirmation from '../ActionConfirmation.svelte';
	import { local } from '#lib/stores/local.ts';
	import { entityOf, relationsOf, type GuidRow } from '#lib/stores/guids.ts';
	import { availabilityOptions, roundRoleLabel, isTeamMember, isTeamAdmin } from './roundRules.ts';
	import { confirmRoundRole, endRound } from '#lib/stores/remote.ts';
	let { round, team }: { round: GuidRow; team: GuidRow } = $props();
	const mine = $derived(
		relationsOf(round.rk).find((row) => row.rk === $local.caller_id)
	);
	const membership = $derived(relationsOf(team.rk).find((row) => row.rk === $local.caller_id));
	const teamEntity = $derived(entityOf(team.rk));
	const member = $derived(isTeamMember(membership));
	const roles = ['unavailable', 'available'] as const;
	const options = $derived(availabilityOptions(mine?.role, isTeamAdmin(membership)));
	const showActions = $derived(member && !!mine && teamEntity?.state !== 'complete' && !['complete', 'eliminated'].includes(String(round.state)));
</script>

{#if showActions}
		{#each roles.filter((role) => options.includes(role)) as role}<ActionConfirmation
				inline
				arrow={role === 'available'}
				showLabel
				name={roundRoleLabel(role)}
				message={`mark yourself as ${roundRoleLabel(role)}?`}
				action={() => confirmRoundRole(round.rk, role)}
			/>{/each}
	{/if}

{#if teamEntity?.state === 'active' && teamEntity.manual_round_count &&
	round.state === 'pending' && membership?.state !== 'left' && isTeamAdmin(membership)}
	<ActionConfirmation inline arrow showLabel name="end round"
		message={`End ${round.name} and start the next round?`}
		navigate={false} action={() => endRound(round.rk)} />
{/if}
