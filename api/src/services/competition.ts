import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import { saveMembership, startDraw, score } from "../helpers/compActions";

export async function updateEntry(context: InvocationContext, ...args: Parameters<typeof saveMembership>) {
    await saveMembership(...args);
    await emitEvent(context, { action: updateEntry.name, subject: args[0] });
}

export async function drawCompetition(context: InvocationContext, ...args: Parameters<typeof startDraw>) {
    await startDraw(...args);
    await emitEvent(context, { action: drawCompetition.name, subject: args[0].rowKey });
}

export async function scoreCompetition(...args: Parameters<typeof score>) {
    const outcome = await score(...args);
    if (!("recorded" in outcome)) return outcome;
    const [competition, matchId, , , , , context] = args;
    await emitEvent(context, { action: scoreCompetition.name, subject: matchId, target: competition.rowKey });
    return outcome.recorded;
}
