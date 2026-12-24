import { guids, hrefOf, typeOf } from '#lib/stores/guids.ts';
import { ApiError, callApi, type ApiResponse } from '#lib/stores/api.ts';
export { callApi, type ApiResponse } from '#lib/stores/api.ts';

// Named mutations own their endpoint/payload and graph refresh. Components only
// execute callbacks; a returned subject is navigation data, not an instruction.
export type NavigationResponse<T = unknown> = ApiResponse<T> & {
	subject: string;
};

export class ActionRefreshError extends Error {
	constructor(
		message: string,
		public readonly retry: () => Promise<ApiResponse>
	) {
		super(message);
		this.name = 'ActionRefreshError';
	}
}

async function mutate(
	endpoint: string,
	data: Record<string, unknown> = {},
	signed = true
): Promise<ApiResponse> {
	const result = await callApi(endpoint, data, signed).catch(async (error: unknown) => {
		if (error instanceof ApiError && !error.code)
			await guids.refresh().catch(() => {});
		throw error;
	});
	const response = result;
	const refresh = async (): Promise<ApiResponse> => {
		try {
			await guids.refresh();
			return response;
		} catch (error) {
			throw new ActionRefreshError(
				`${result.message} (could not refresh: ${error instanceof Error ? error.message : 'unknown error'})`,
				refresh
			);
		}
	};
	return refresh();
}

async function mutateWithSubject(
	endpoint: string,
	data: Record<string, unknown> = {},
	signed = true
): Promise<NavigationResponse> {
	const result = await mutate(endpoint, data, signed);
	if (!result.subject)
		throw new Error(
			'The action response did not include a navigation subject.'
		);
	return { ...result, subject: result.subject };
}

export const activateLadder = (ladderId: string) =>
	mutateWithSubject(`ladder/${ladderId}/activate`);
export const joinLadder = (ladderId: string) =>
	mutateWithSubject(`ladder/${ladderId}/join`);
export const acceptLadderMember = (ladderId: string, userId: string) =>
	mutate(`ladder/${ladderId}/accept`, { user_id: userId });
export const acceptLadderPair = (ladderId: string, userIds: [string, string]) =>
	mutate(`ladder/${ladderId}/accept`, { user_ids: userIds });
export const createMatch = (
	ladderId: string,
	challengerId: string,
	defenderId: string
) =>
	mutate('match/create', {
		ladder_id: ladderId,
		challenger_id: challengerId,
		defender_id: defenderId
	});

export const setTeamMemberRank = (teamId: string, userId: string, ranked: boolean) =>
	mutate(`team/${teamId}/rank`, { user_id: userId, ranked });
export const swapTeamMemberRank = (teamId: string, userId: string, adjacentId: string, from: number, to: number) =>
	mutate(`team/${teamId}/rank`, { user_id: userId, swap: { user_id: adjacentId, from, to } });
export const acceptTeamMember = (teamId: string, userId: string) =>
	mutate(`team/${teamId}/accept`, { user_id: userId });
export const acceptGroupMember = (groupId: string, userId: string) =>
	mutate(`group/${groupId}/accept`, { user_id: userId });
export const setRoundRole = (
	roundId: string,
	role: 'available' | 'unavailable' | 'selected',
	userId?: string
) =>
	mutate(`round/${roundId}/role`, {
		role,
		...(userId ? { user_id: userId } : {})
	});

export const createLadder = (data: Record<string, unknown>) =>
	mutateWithSubject('ladder/create', data);
export const updateLadder = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`ladder/${id}/update`, data);
export const deleteLadder = (id: string) =>
	mutateWithSubject(`ladder/${id}/delete`);
export const createGroup = (data: Record<string, unknown>) =>
	mutateWithSubject('group/create', data);
export const updateComp = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`comp/${id}/update`, data);
export const updateGroup = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`group/${id}/update`, data);
export const activateGroup = (id: string) =>
	mutateWithSubject(`group/${id}/activate`);
export const joinGroup = (id: string) => mutateWithSubject(`group/${id}/join`);
export const createCompetition = (data: Record<string, unknown>) =>
	mutateWithSubject('comp/create', data);
export const competitionEntry = (
	id: string,
	action: 'activate' | 'join' | 'leave' | 'draw' | 'accept' | 'seed' | 'unseed',
	entrantId?: string
) => mutateWithSubject(`comp/${id}/${action}`,
	entrantId?.startsWith('pair_') ? { pair_id: entrantId } :
	entrantId ? { user_id: entrantId } : {});
export const swapCompetitionSeed = (id: string, entrantId: string, adjacentId: string, from: number, to: number) =>
	mutateWithSubject(`comp/${id}/seed`, {
		...(entrantId.startsWith('pair_') ? { pair_id: entrantId } : { user_id: entrantId }),
		swap: { entrant_id: adjacentId, from, to }
	});
export const acceptCompetitionPair = (id: string, userIds: string[]) =>
	mutateWithSubject(`comp/${id}/accept`, { user_ids: userIds });
export const recordElimResult = (
	id: string,
	matchId: string,
	action: 'score' | 'correct',
	firstId: string,
	secondId: string,
	result: { first_score: number[]; second_score: number[] }
) =>
	mutateWithSubject(`comp/${id}/${action}`, {
		match_id: matchId,
		first_id: firstId,
		second_id: secondId,
		...result
	});
export const forfeitCompetitionMatch = (
	id: string,
	matchId: string,
	firstId: string,
	secondId: string
) => mutateWithSubject(`comp/${id}/forfeit`, {
	match_id: matchId,
	first_id: firstId,
	second_id: secondId
});
export const createTeam = (data: Record<string, unknown>) =>
	mutateWithSubject('team/create', data);
export const activateTeam = (id: string) =>
	mutateWithSubject(`team/${id}/activate`);
export const joinTeam = (id: string) =>
	mutateWithSubject(`team/${id}/join`);
export const syncTeam = (id: string) => mutate(`team/${id}/sync`);
export const acceptMatch = (id: string) =>
	mutateWithSubject(`match/${id}/accept`);
export const completeMatch = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`match/${id}/complete`, data);
export const forfeitMatch = (id: string, data: Record<string, unknown> = {}) =>
	mutateWithSubject(`match/${id}/forfeit`, data);
export const withdrawMatch = (id: string) => mutate(`match/${id}/withdraw`);
export const retirePair = (id: string) =>
	mutateWithSubject(`pair/${id}/retire`);
export const updateUser = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`user/${id}/update`, data);
export const deleteUser = (id: string) =>
	mutateWithSubject(`user/${id}/delete`);
export const registeredDevices = () =>
	callApi<{ count: number }>('user/devices', { revokeOthers: false });
export const revokeOtherDevices = () =>
	callApi<{ count: number }>('user/devices', { revokeOthers: true });

type DeviceIdentity = { user_id: string; device_id: string };
export const createUser = (data: {
	name: string;
	email: string;
	phone?: string;
	key: string;
	proof: string;
}) => callApi<DeviceIdentity>('user/create', data, false);
export const loginUser = (data: { email: string; proof: string; key: string }) =>
	callApi<DeviceIdentity>('user/login', data, false);
export const requestEmailChangeCode = (email: string) =>
	callApi<{ challenge: string }>('user/otp', { email, changeEmail: true });
export const requestOtp = (email: string) =>
	callApi<{ exists: boolean; challenge: string }>('user/otp', { email }, false);
export const verifyOtp = (email: string, challenge: string, otp: string) =>
	callApi<{ proof: string }>('user/otp/verify', { email, challenge, otp }, false);
export const getTeamOptions = (data: Record<string, unknown>) =>
	callApi<{ kind: string; options: { id: string; name: string }[] }>(
		'team/options',
		data,
		false
	);
export const updatePushSubscription = (
	subscription: PushSubscriptionJSON | null
) => callApi('user/push', { subscription });
export function createMessage(parentId: string, text: string) {
	const type = parentId.split('_')[0];
	if (!['match', 'round', 'group'].includes(type))
		throw new Error('Messages require a match, round or group');
	return mutate('message/create', { [`${type}_id`]: parentId, text });
}

// The app owns routes for destinations without an entity.
export function navigationHref(subject: string): string {
	if (subject === 'LOGIN') return '/login';
	if (!subject.includes('_') || /[/\\?#]/.test(subject))
		throw new Error('Invalid navigation subject');
	return hrefOf(subject);
}

export const removeGroupMember = (id: string, userId: string) =>
	mutateWithSubject(`group/${id}/remove`, { user_id: userId });
export const endGroupTeam = (id: string, teamId: string) =>
	mutateWithSubject(`group/${id}/end-team`, { team_id: teamId });

export const awayLadder = (id: string) =>
	mutateWithSubject(`ladder/${id}/away`);
export const returnLadder = (id: string) =>
	mutateWithSubject(`ladder/${id}/return`);
export const leaveLadder = (id: string) =>
	mutateWithSubject(`ladder/${id}/leave`);
export const leaveTeam = (id: string) => mutateWithSubject(`team/${id}/leave`);
export const leaveGroup = (id: string) =>
	mutateWithSubject(`group/${id}/leave`);

export const endRound = (id: string) => mutate(`round/${id}/end`);
export const confirmRoundRole = (
	id: string,
	role: 'available' | 'unavailable'
) => mutateWithSubject(`round/${id}/role`, { role });

export const createMatchConfirmation = (
	id: string,
	challenger: string,
	defender: string
) =>
	mutateWithSubject('match/create', {
		ladder_id: id,
		challenger_id: challenger,
		defender_id: defender
	});
export const acceptLadderMemberConfirmation = (id: string, user: string) =>
	mutateWithSubject(`ladder/${id}/accept`, { user_id: user });
export const acceptTeamMemberConfirmation = (id: string, user: string) =>
	mutateWithSubject(`team/${id}/accept`, { user_id: user });

export const rejectJoinRequest = (id: string, userId: string) =>
	mutate(`${typeOf(id)}/${id}/reject`, { user_id: userId });

export const rejectCreationRequest = (id: string) =>
	mutateWithSubject(`${typeOf(id)}/${id}/reject-creation`);

export const createLeague = (name: string, matchFormat: string) =>
	mutateWithSubject('league/create', { name, match_format: matchFormat });
export const updateLeague = (id: string, data: Record<string, unknown>) =>
	mutateWithSubject(`league/${id}/update`, data);
export const leagueAction = (leagueId: string, action: 'activate' | 'join' | 'leave' | 'accept' | 'reject' | 'revert' | 'bracket' | 'replace' | 'start' | 'advance' | 'end',
	data: Record<string, unknown> = {}) => mutateWithSubject(`league/${leagueId}/${action}`, data);
export const recordLeagueResult = (leagueId: string, matchId: string, action: 'score',
	data: Record<string, unknown> = {}) => mutateWithSubject(`league/${leagueId}/${action}`, { ...data, match_id: matchId });

export interface CourtSlot {
	court_id: string;
	court_name: string;
	booking_url: string;
	start: number;
}

export interface CourtAvailability {
	slots: CourtSlot[];
}

export const checkMatchCourt = (matchId: string, date: string) =>
	callApi<CourtAvailability>(`match/${matchId}/court/check`, { date });

export const startCourtVisit = (id: string, date: string, slot: CourtSlot) =>
	callApi<{ visit: string }>(`match/${id}/court/start`, {
		date, start: slot.start, court_id: slot.court_id,
		session_id: new URL(slot.booking_url).searchParams.get('SessionID')
	});

export async function checkCourtVisit(id: string, visit: string) {
	const response = await callApi<{ status: 'pending'; date: string; slot: CourtSlot } | { status: 'confirmed' | 'inactive' }>(
		`match/${id}/court/verify`, { visit });
	if (response.result?.status === 'confirmed') await guids.refresh();
	return response.result;
}

export const cancelMatchCourt = (matchId: string, reference: string) =>
	mutate(`match/${matchId}/court/cancel`, { reference });
