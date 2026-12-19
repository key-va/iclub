import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { progressLeagueRound } from "../helpers/advanceLeagueSchedule";

export async function releasePlayer(ladderId: string, playerId: string, attributes: Record<string, unknown>, context: InvocationContext) {
    await doUpsertRelation(ladderId, playerId, { ...attributes, state: "active" });
    await emitEvent(context, { action: releasePlayer.name, subject: playerId, target: ladderId });
}

export async function advanceLeagueRound(context: InvocationContext, leagueId: string, ...args: Parameters<typeof progressLeagueRound>) {
    const changed = await progressLeagueRound(...args);
    if (changed) await emitEvent(context, { action: advanceLeagueRound.name, subject: args[0].rowKey, target: leagueId });
    return changed;
}
