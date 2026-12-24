import { odata, type TableClient, type TransactionAction } from "@azure/data-tables";
import type { InvocationContext } from "@azure/functions";
import { acquireGuard } from "../helpers/operationGuard";
import { isParticipant } from "../helpers/permissions";
import { logScheduled } from "../helpers/logResponse";
import { markChanged } from "../helpers/hourlyWork";
import { emitEvent } from "../helpers/emitEvent";

type Row = Record<string, any>;
const day = 86_400_000;

export function needsAwayUpdate(ladder: Row, row: Row, now: number) {
    if (ladder.state !== "active" || row.state !== "away" || !isParticipant(row) ||
        !row.rowKey.startsWith(ladder.format === "doubles" ? "pair_" : "user_") || !(row.rank > 0)) return false;
    const period = Number(ladder.play_period ?? 9) * day;
    return period > 0 && (!row.away_since || now - row.away_since >= period);
}

// Commit each swap together in the ladder partition. The hourly integrity job
// can rebuild the inverse relations if publication is interrupted.
async function save(client: TableClient, rows: Row[]) {
    const updates: TransactionAction[] = rows.map(({ timestamp, etag, ...row }) =>
        ["update", row as { partitionKey: string; rowKey: string }, "Replace", { etag }]);
    await markChanged();
    try {
        await client.submitTransaction(updates);
    } catch (error: any) {
        // A simultaneous match action changed a participant. Reload the ladder next hour.
        if ([404, 409, 412].includes(error.statusCode)) return false;
        throw error;
    }
    for (const { partitionKey, rowKey, timestamp, etag, ...attributes } of rows)
        await client.upsertEntity({ partitionKey: rowKey, rowKey: partitionKey, ...attributes }, "Replace");
    return true;
}

export async function advanceAwayRanks(client: TableClient, id: string, now: number, context: InvocationContext) {
    const reload = () => client.getEntity("ladder", id);
    const ladder = await reload();
    if (ladder.state !== "active") return false;
    const guard = await acquireGuard(id, 180_000, ladder, reload);
    if (!guard) return false;
    try {
        const period = Number(ladder.play_period ?? 9) * day;
        const prefix = ladder.format === "doubles" ? "pair_" : "user_";
        const order: Row[] = [];
        for await (const row of client.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${id}` } }))
            if (row.rowKey.startsWith(prefix) && isParticipant(row) && Number(row.rank) > 0) order.push(row);
        order.sort((a, b) => a.rank - b.rank);
        let changed = false;
        // Bottom up lets one available competitor pass a whole block of due absences.
        // Repeat for missed ticks, advancing the clock by whole periods without drift.
        let moved: boolean;
        do {
            moved = false;
            let hasOpponentBelow = false;
            for (let i = order.length - 1; i >= 0; i--) {
                const entry = order[i];
                if (entry.state !== "away") { hasOpponentBelow = true; continue; }
                if (!needsAwayUpdate(ladder, entry, now)) continue;
                await guard.renew();
                const away = await client.getEntity(id, entry.rowKey);
                if (away.rank !== entry.rank || !needsAwayUpdate(ladder, away, now)) return changed;
                const since = Number(away.away_since);
                if (!since || !hasOpponentBelow) {
                    // Start existing absences prospectively. Never bank drops at the bottom.
                    away.away_since = since ? since + Math.floor((now - since) / period) * period : now;
                    if (!await save(client, [away])) return changed;
                    order[i] = away;
                    changed = true;
                    continue;
                }
                const next = order[i + 1];
                if (next.state === "away") continue; // Wait for the participant below to move or return.
                const promoted = await client.getEntity(id, next.rowKey);
                if (promoted.rank !== next.rank || promoted.state !== next.state || !isParticipant(promoted)) return changed;
                if (promoted.state === "cooling" && !promoted.cooling_since) {
                    const sinceCooling = new Date(promoted.timestamp).getTime();
                    if (Number.isFinite(sinceCooling)) promoted.cooling_since = sinceCooling;
                }
                away.away_since = since + period;
                [away.rank, promoted.rank] = [promoted.rank, away.rank];
                if (ladder.ladder_system === "win_points") away.points = Number(away.points ?? 0) + 1;
                if (!await save(client, [away, promoted])) return changed;
                order[i] = promoted;
                order[i + 1] = away;
                changed = moved = true;
                await logScheduled(context, { action: "ladder/away-drop", target: away.rowKey,
                    subject: id, success: true, message: "Away for a playing period. Moved down one rank." });
                await emitEvent(context, { action: "awayRankDrop", subject: away.rowKey, target: id });
            }
        } while (moved);
        return changed;
    } finally {
        await guard.release();
    }
}
