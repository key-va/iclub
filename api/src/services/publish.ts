import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";

// These services publish committed graph changes. Read-only and replay paths
// can republish through doGuidsToPrivate without announcing a new change.
function publication(action: string) {
    return async (context: InvocationContext, subject: string, clubId?: string) => {
        await doGuidsToPrivate(clubId);
        await emitEvent(context, { action, subject });
    };
}

export const acceptGroupMember = publication("acceptGroupMember");
export const acceptLadderMember = publication("acceptLadderMember");
export const acceptMatch = publication("acceptMatch");
export const acceptTeamMember = publication("acceptTeamMember");
export const activateLadder = publication("activateLadder");
export const bookCourt = publication("bookCourt");
export const cancelCourt = publication("cancelCourt");
export const changeMembership = publication("changeMembership");
export const createClub = publication("createClub");
export const createLadder = publication("createLadder");
export const createMatch = publication("createMatch");
export const deleteLadder = publication("deleteLadder");
export const deleteUser = publication("deleteUser");
export const endRound = publication("endRound");
export const endTeam = publication("endTeam");
export const joinGroup = publication("joinGroup");
export const joinLadder = publication("joinLadder");
export const joinTeam = publication("joinTeam");
export const rankTeamMember = publication("rankTeamMember");
export const retirePair = publication("retirePair");
export const setRoundRole = publication("setRoundRole");
export const updateCompetition = publication("updateCompetition");
export const updateGroup = publication("updateGroup");
export const updateLadder = publication("updateLadder");
export const updateUser = publication("updateUser");
export const withdrawMatch = publication("withdrawMatch");
export const createLeague = publication("createLeague");
export const activateLeague = publication("activateLeague");
export const updateLeague = publication("updateLeague");
export const updateBracket = publication("updateBracket");
export const joinLeague = publication("joinLeague");
export const recordLeagueResult = publication("recordLeagueResult");
export const activateParticipant = publication("activateParticipant");
