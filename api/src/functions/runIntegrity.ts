import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { bookingReference } from "../helpers/bookingData";
import { purgeExpiredOtps } from "../helpers/otpChallenge";
import type { InvocationContext } from "@azure/functions";
import { TableClient, odata } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { enterGraph } from "../helpers/graphMaintenance";
import { repairGraph } from "../helpers/graphIntegrity";
import { clearRecovery, readRecovery } from "../helpers/recovery";
import { errorDetails } from "../helpers/diagnostics";
import { logScheduled } from "../helpers/logResponse";
import { hourlyWork, markChanged, enqueueNotice, flushHourly } from "../helpers/hourlyWork";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { doSendPush } from "../helpers/doSendPush";
import { recoverCompetition } from "./compDraw";
import { recoverLeague } from "./league";
import { recoverTeamImport } from "./teamCreate";

const endpoint = `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`;
const credential = new DefaultAzureCredential();
const graph = new TableClient(endpoint, "guids", credential);
const ops = new TableClient(endpoint, "ops", credential);
const partition = (name: string) => ops.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${name}` } });

async function guards() {
    const protectedIds = new Set<string>();
    for await (const row of partition("operation_guard")) {
        if (Number(row.expires) <= Date.now() && row.etag) {
            try {
                await ops.deleteEntity(row.partitionKey, row.rowKey, { etag: row.etag });
                continue;
            } catch (error) {
                if (errorDetails(error).status === 404) continue;
                if (errorDetails(error).status !== 412) throw error;
            }
        }
        protectedIds.add(row.rowKey);
    }
    return protectedIds;
}

// Only terminal states can invalidate a saved request. Scores and replacements
// still need replay even when the initial entity write already succeeded.
async function clearFinished(rows: Record<string, any>[], guarded: Set<string>) {
    const entities = new Map(rows.filter(r => !r.partitionKey.includes("_")).map(r => [r.rowKey, r]));
    // Replacing a pending selection resets its storage timestamp. Verification only reads it.
    const pendingCourtCutoff = Date.now() - 60 * 60_000;
    const attributed = new Set(rows.filter(r => r.partitionKey.startsWith("booking_") && r.role === "booked_by")
        .map(r => r.partitionKey));
    const linkedBookings = new Set(rows.filter(r => r.partitionKey.startsWith("match_") && r.rowKey.startsWith("booking_"))
        .map(r => r.partitionKey + "|" + r.rowKey));
    for (const kind of ["comp_draw","match_withdrawal","creation_rejection","court_booking"]) {
        for await (const row of partition(kind)) {
            if (!row.etag || guarded.has(row.rowKey)) continue;
            const entity = entities.get(row.rowKey);
            const reference = bookingReference(row);
            // Earlier external bookings retained the initiator only in the private claim.
            const booking = entities.get(row.booking_id);
            if (kind === "court_booking" && row.status === "confirmed" && reference &&
                typeof row.booking_id === "string" && typeof row.initiated_by === "string" &&
                row.ext_venue && booking?.ext_venue === row.ext_venue && booking.state === "confirmed" &&
                bookingReference(booking) === reference && linkedBookings.has(row.rowKey + "|" + row.booking_id) &&
                !attributed.has(row.booking_id) && entities.get(row.initiated_by)?.partitionKey === "user" &&
                entities.get(row.initiated_by)?.state !== "archived") {
                if (guarded.has(row.booking_id) || guarded.has(row.initiated_by)) continue;
                await markChanged();
                await doUpsertRelation(row.booking_id, row.initiated_by, { role: "booked_by" });
                attributed.add(row.booking_id);
            }
            const done = kind === "comp_draw" ||
                (kind === "court_booking" && row.status === "pending" && row.ext_venue &&
                    new Date(row.timestamp).getTime() <= pendingCourtCutoff) ||
                (kind === "match_withdrawal" && entity && entity.state !== "withdrawing") ||
                (kind === "creation_rejection" && entity && entity.state !== "rejected") ||
                (kind === "court_booking" && entity?.state === "complete" && row.status === "confirmed" &&
                    reference && (row.booking_id
                        ? linkedBookings.has(row.rowKey + "|" + row.booking_id) && bookingReference(entities.get(row.booking_id)) === reference
                        : reference === entity.court_booking_reference));
            if (done) await ops.deleteEntity(kind, row.rowKey, { etag: row.etag });
        }
    }
}

async function inspect(context: InvocationContext) {
    const release = await enterGraph("integrity", context);
    if (!release) { context.warn("Graph inspection deferred while writers are active"); return []; }
    try {
        const guarded = await guards();
        const rows = [];
        const deadline = Date.now() + 30000;
        for await (const row of graph.listEntities()) {
            rows.push(row);
            if (["operation_guard","operation_until","operational_until","team_request_until"]
                .some(key => Number(row[key]) > Date.now())) guarded.add(row.rowKey);
        }
        await clearFinished(rows, guarded);
        let warnings = 0;
        const writes = await repairGraph(graph, rows, {
            guarded, recovery: readRecovery, finish: clearRecovery,
            async beforeWrite() {
                if (Date.now() >= deadline) throw Error("Graph repair time budget reached");
                await markChanged();
            },
            notify: async (_, message) => enqueueNotice(message),
            warn(reason, id) { if (warnings++ < 20) context.warn(reason, id); }
        });
        if (writes || warnings) await logScheduled(context, { action: "graph/integrity", success: true,
            message: `Repaired ${writes} rows, flagged ${warnings} for review` });
        return rows.filter(row => !guarded.has(row.rowKey));
    } finally { await release(); }
}

// Slow work, including external team imports, runs outside exclusive maintenance.
// Each action reloads its source and acquires the same guard as an interactive request.
async function resume(rows: Record<string, any>[], context: InvocationContext) {
    const competitions = new Set<string>(), teams = new Set<string>();
    const leagues = new Map<string, string[]>();
    const owners = new Map<string, string[]>();
    for (const row of rows) {
        if (row.partitionKey === "comp" && row.state === "drawing") competitions.add(row.rowKey);
        if (row.partitionKey === "team" && row.state === "importing") teams.add(row.rowKey);
        if (row.partitionKey.startsWith("league_") && /^(season|match)_/.test(row.rowKey))
            owners.set(row.rowKey, [...(owners.get(row.rowKey) ?? []), row.partitionKey]);
    }
    function leagueWork(id: string, match: boolean) {
        const ids = owners.get(id);
        if (ids?.length !== 1) { context.warn("Missing or ambiguous league owner", id); return; }
        const matches = leagues.get(ids[0]) ?? [];
        if (match) matches.push(id);
        leagues.set(ids[0], matches);
    }
    for (const row of rows) if (row.partitionKey === "season" && row.state === "drawing") leagueWork(row.rowKey, false);
    for (const kind of ["comp_result","draw_notifications"])
        for await (const row of partition(kind)) competitions.add(row.rowKey);
    for await (const row of partition("league_result")) leagueWork(row.rowKey, true);
    async function attempt(id: string, work: () => Promise<void>) {
        try { await work(); }
        catch (error) {
            context.warn("Recovery deferred", id, errorDetails(error));
            await logScheduled(context, { action: "graph/recover", target: id, success: false, message: "Recovery deferred" });
        }
    }
    for (const id of competitions) await attempt(id, () => recoverCompetition(id, context));
    for (const [id, matches] of leagues) await attempt(id, () => recoverLeague(id, matches, context));
    for (const id of teams) await attempt(id, () => recoverTeamImport(id));
}

export async function runHourly(context: InvocationContext, batch: () => Promise<unknown>) {
    await purgeExpiredOtps().catch(error => context.warn("OTP cleanup deferred", errorDetails(error)));
    const work = { dirty: false };
    const rows = await hourlyWork.run(work, () => inspect(context)).catch(error => {
        context.warn("Graph inspection interrupted", errorDetails(error));
        return [];
    });
    const release = await enterGraph("write", context);
    if (!release) { context.warn("Hourly run deferred during graph maintenance"); return; }
    try {
        try {
            return await hourlyWork.run(work, async () => {
                if (rows.length) await resume(rows, context).catch(error => context.warn("Graph recovery deferred", errorDetails(error)));
                return batch();
            });
        } finally {
            await flushHourly(context, doGuidsToPrivate, doSendPush);
        }
    } finally { await release(); }
}
