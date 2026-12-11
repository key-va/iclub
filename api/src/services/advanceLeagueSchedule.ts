import { odata, type TableClient, type TableEntityResult } from "@azure/data-tables";
import { leagueMatchWindow, leagueSeasonClosed } from "./leagueSchedule";

type Row = TableEntityResult<Record<string, unknown>>;

async function update(client: TableClient, row: Row, fields: Record<string, unknown>) {
    try {
        await client.updateEntity({ partitionKey: row.partitionKey, rowKey: row.rowKey, ...fields },
            "Merge", { etag: row.etag });
        return true;
    } catch (error: any) {
        if (error?.statusCode === 404 || error?.statusCode === 412) return false;
        throw error;
    }
}

export async function advanceLeagueMatch(client: TableClient, season: Row, match: Row, now: number) {
    if ((match.league_points !== 1 && match.league_points !== 2) || match.pending_league_result ||
        !["pending", "waiting", "active"].includes(String(match.state))) return false;
    const { opened, closed } = leagueMatchWindow(season, match, now);
    const state = closed ? "incomplete" : opened ? "active" : match.state;
    if (state !== match.state && await update(client, match, { state })) return state;
}

export async function advanceLeagueSchedule(client: TableClient, now = Date.now(), onRelease?: (match: Row) => void) {
    const seasons = new Map<string, Row>();
    for await (const season of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq 'season' and state eq 'active'` }
    })) {
        if (season.league_id) seasons.set(season.rowKey, season);
    }
    if (!seasons.size) return false;

    let changed = false;
    for (const state of ["pending", "waiting", "active"]) {
        for await (const match of client.listEntities({
            queryOptions: { filter: odata`PartitionKey eq 'match' and state eq ${state}` }
        })) {
            const season = seasons.get(String(match.season_id));
            if (!season) continue;
            const transition = await advanceLeagueMatch(client, season, match, now);
            if (transition) changed = true;
            if (transition === "active") onRelease?.(match);
        }
    }
    for (const season of seasons.values()) {
        if (season.scoring_closed !== true && leagueSeasonClosed(season, now) &&
            await update(client, season, { scoring_closed: true })) changed = true;
    }
    return changed;
}
