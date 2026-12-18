import { removeLegacyGuards } from "../services/operationGuard";
import { logScheduled } from "../services/logResponse";
import { errorDetails } from "../services/diagnostics";
import { advanceDueLeagueRounds } from "./league";
import { doCompetitorUsers } from "../services/doCompetitorUsers";
import { app, InvocationContext, Timer } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doUpsertRelation } from "../services/doUpsertRelation";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doCompleteMatch } from "../services/doCompleteMatch";
import { doFindDueMatches, MatchDeadlineState } from "../services/doFindDueMatches";
import { doSendPush } from "../services/doSendPush";
import { doPostMessage, botId } from "../services/doPostMessage";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const WARNING_HOURS = { pending: 12, active: 24 };

// Records the action as a bot message in the match history and notifies both players with it
async function postBotMessage(context: InvocationContext, matchId: string, name: string, text: string): Promise<void> {

    const messageId = await doPostMessage(guidsClient, { matchId, text, senderId: botId });

    await doSendPush({
        userIds: await playersOf(matchId),
        heading: name,
        content: text,
        path: `match/${matchId}`,
        entityId: messageId,
        collapseId: `${matchId}_bot`
    }, context);
}

async function playersOf(matchId: string): Promise<string[]> {

    const players: string[] = [];

    for await (const relation of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${matchId}` }
    })) {
        if (relation.role === "challenger" || relation.role === "defender") players.push(...await doCompetitorUsers(guidsClient, relation.rowKey as string));
    }

    return players;
}

// Forfeits, on behalf of the defender, matches that missed their deadline: pending matches never accepted
// within cool_period, active matches never played within play_period. Both players are notified.
// Returns true when the public graph changed.
async function forfeitOverdueMatches(context: InvocationContext, state: MatchDeadlineState): Promise<boolean> {

    let forfeited = 0;

    for (const { matchId, name, defenderId } of await doFindDueMatches(state)) {
        const result = await doCompleteMatch({ matchId, forfeiterId: defenderId }, context);

        await logScheduled(context, {
            action: "match/forfeit", target: matchId, success: result.ok,
            subject: result.ok ? matchId : result.subject,
            message: result.ok
                ? (state === "pending" ? "Match forfeited after the acceptance deadline" : "Match forfeited after the play deadline")
                : result.message
        });
        if (result.ok) {
            await postBotMessage(context, matchId, name, `Time violation, ${state} match forfeited`);
            forfeited++;
        } else {
            context.warn(`Could not forfeit ${matchId}: ${result.message}`);
        }
    }


    return forfeited > 0;
}

// Warns both players once, in the hourly run that falls in the warning window before their match will be forfeited.
// Returns true when the public graph changed.
async function warnDueMatches(context: InvocationContext, state: MatchDeadlineState): Promise<boolean> {

    const due = await doFindDueMatches(state, {
        afterMs: (WARNING_HOURS[state] - 1) * HOUR_MS,
        withinMs: WARNING_HOURS[state] * HOUR_MS
    });

    for (const { matchId, name } of due) {
        await postBotMessage(context, matchId, name, `Time violation warning, ${state} match will be forfeited`);
        await logScheduled(context, {
            action: "match/warn", target: matchId, subject: matchId, success: true,
            message: state === "pending" ? "Acceptance deadline warning posted" : "Play deadline warning posted"
        });
    }


    return due.length > 0;
}

// Returns cooling players to active once the ladder's cool_period (days) has passed since they began cooling.
// A relation row's storage timestamp is when it was last written, which is when the player started cooling.
// Returns true when the public graph changed.
async function releaseCoolingPlayers(context: InvocationContext): Promise<boolean> {

    let released = 0;

    for await (const ladder of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${"ladder"}` }
    })) {
        const ladderId = ladder.rowKey as string;
        const coolMs = Number(ladder.cool_period ?? 3) * DAY_MS;

        for await (const relation of guidsClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${ladderId}` }
        })) {
            if (relation.is_participant !== true || relation.state !== "cooling") continue;

            const since = Date.parse(String(relation.timestamp));

            if (Number.isNaN(since) || Date.now() - since < coolMs) continue;

            const { partitionKey, rowKey, timestamp, etag, ...attributes } = relation;

            await doUpsertRelation(ladderId, rowKey as string, { ...attributes, state: "active" });
            await logScheduled(context, {
                action: "ladder/release", target: rowKey as string, subject: ladderId,
                success: true, message: "Cooling period ended"
            });
            released++;
        }
    }


    return released > 0;
}

// Hourly batch. Forfeits run first so a defender who has just lost starts cooling from this run.
export async function batchHourly(_timer: Timer, context: InvocationContext): Promise<void> {

    try {
        const changed = [
            await forfeitOverdueMatches(context, "pending"),
            await forfeitOverdueMatches(context, "active"),
            await releaseCoolingPlayers(context),
            await warnDueMatches(context, "pending"),
            await warnDueMatches(context, "active")
        ];

        if (changed.some(Boolean)) await doGuidsToPrivate();
        await advanceDueLeagueRounds(context);
        await removeLegacyGuards(guidsClient).catch(error => context.warn("Legacy guard cleanup failed", errorDetails(error)));
    } catch (error) {
        await logScheduled(context, { action: "batch/hourly", success: false, message: "Hourly processing interrupted" });
        context.error("Hourly processing failed", errorDetails(error));
        throw error;
    }
}

app.timer("batchHourly", {
    schedule: "0 0 * * * *",
    handler: batchHourly
});
