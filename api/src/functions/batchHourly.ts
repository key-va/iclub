import { advanceAwayRanks, needsAwayUpdate } from "../services/awayRanks";
import { releasePlayer } from "../services/schedule";
import { callAsBot } from "../helpers/callAsBot";
import { removeLegacyGuards } from "../helpers/operationGuard";
import { logScheduled } from "../helpers/logResponse";
import { errorDetails } from "../helpers/diagnostics";
import { advanceDueLeagueRounds } from "./league";
import { app, InvocationContext, Timer } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { completeMatch } from "../services/completeMatch";
import { doFindDueMatches, MatchDeadlineState } from "../helpers/doFindDueMatches";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const guidsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential()
);

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const warnings = {
    pending: "Time violation warning, 24 hours remain to accept this match",
    active: "Time violation warning, 24 hours remain to complete this match"
};

// Forfeits, on behalf of the defender, matches that missed their deadline: pending matches never accepted
// within cool_period, active matches never played within play_period. The challenger wins without an expiry message.
// Returns true when the public graph changed.
async function forfeitOverdueMatches(context: InvocationContext, state: MatchDeadlineState): Promise<boolean> {

    let forfeited = 0;

    for (const { matchId, defenderId } of await doFindDueMatches(state)) {
        const result = await completeMatch({ matchId, forfeiterId: defenderId }, context);

        await logScheduled(context, {
            action: "match/forfeit", target: matchId, success: result.ok,
            subject: result.ok ? matchId : result.subject,
            message: result.ok
                ? (state === "pending" ? "Match forfeited after the acceptance deadline" : "Match forfeited after the play deadline")
                : result.message
        });
        if (result.ok) {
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
        afterMs: DAY_MS - HOUR_MS,
        withinMs: DAY_MS
    });

    for (const { matchId } of due) {
        await callAsBot("message/create", { match_id: matchId, text: warnings[state] });
        await logScheduled(context, {
            action: "match/warn", target: matchId, subject: matchId, success: true,
            message: state === "pending" ? "Acceptance deadline warning posted" : "Play deadline warning posted"
        });
    }


    return due.length > 0;
}

// Share the hourly ladder scan between cooling releases and away rank changes.
async function updateLadderPeriods(context: InvocationContext): Promise<boolean> {
    const now = Date.now();
    let changed = false;

    for await (const ladder of guidsClient.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${"ladder"}` }
    })) {
        const ladderId = ladder.rowKey as string;
        let awayDue = false;
        const coolMs = Number(ladder.cool_period ?? 3) * DAY_MS;

        for await (const relation of guidsClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${ladderId}` }
        })) {
            if (needsAwayUpdate(ladder, relation, now)) awayDue = true;
            if (relation.is_participant !== true || relation.state !== "cooling") continue;

            const since = Number(relation.cooling_since ?? Date.parse(String(relation.timestamp)));

            if (Number.isNaN(since) || Date.now() - since < coolMs) continue;

            const { partitionKey, rowKey, timestamp, etag, cooling_since, ...attributes } = relation;

            await releasePlayer(ladderId, rowKey as string, attributes, context);
            await logScheduled(context, {
                action: "ladder/release", target: rowKey as string, subject: ladderId,
                success: true, message: "Cooling period ended"
            });
            changed = true;
        }
        if (awayDue && await advanceAwayRanks(guidsClient, ladderId, now, context)) changed = true;
    }
    return changed;
}

// Hourly batch. Forfeits run first so a defender who has just lost starts cooling from this run.
export async function batchHourly(_timer: Timer, context: InvocationContext): Promise<void> {

    try {
        const changed = [
            await forfeitOverdueMatches(context, "pending"),
            await forfeitOverdueMatches(context, "active"),
            await updateLadderPeriods(context),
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
