import { purgeBooking } from "./courtBookingStore";
import { isSystemAdmin } from "./requestScope";
import { recordTarget } from "./requestScope";
import { errorDetails } from "./diagnostics";
import { isAdmin, isParticipant, isArchived, archivedResponse } from "./permissions";
import { signatureFailure } from "./signatureError";
import { roundRobinDraw } from "./roundRobinDraw";
import { isSingleSetResult, matchFormatRules, setsWon } from "./matchFormats";
import { createHash } from "node:crypto";
import { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, TransactionAction, odata } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doSignatureVerification } from "./doSignatureVerification";
import { doUpsertEntity } from "./doUpsertEntity";
import { findOwningClub } from "./findOwningClub";
import { doUpsertRelation } from "./doUpsertRelation";
import { doGuidsToPrivate } from "./doGuidsToPrivate";
import { doCompetitorUsers } from "./doCompetitorUsers";
import { notificationName } from "./notificationName";
import { doSendPush } from "./doSendPush";
import { elimBracketId, elimDraw, elimRoundName } from "./elimDraw";

export const client = new TableClient(
    `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential(),
);

export const reply = (status: number, message: string, subject?: string): HttpResponseInit => ({
    status,
    jsonBody: { success: status < 400, message, ...(subject ? { subject } : {}) },
});

function hasStatus(error: unknown, code: number) {
    return (error as { statusCode?: number } | null)?.statusCode === code;
}

type Row = Record<string, unknown> & {
    partitionKey: string;
    rowKey: string;
    etag?: string;
    timestamp?: string;
};

export async function get(pk: string, rk: string): Promise<Row | undefined> {
    try {
        return { ...await client.getEntity(pk, rk), partitionKey: pk, rowKey: rk };
    } catch (error) {
        if (!hasStatus(error, 404)) throw error;
        return undefined;
    }
}

const entryLinks = (id: string) => links(id, "user", "pair");

export function entrantRows(comp: Row, members: Row[]) {
    const prefix = comp.format === "doubles" ? "pair_" : "user_";
    return members.filter(row => row.rowKey.startsWith(prefix) && row.is_participant === true);
}

export async function entryUsers(entrantId: string): Promise<string[]> {
    const members = await doCompetitorUsers(client, entrantId);
    if (entrantId.startsWith("pair_") && members.length !== 2)
        throw new Error("A doubles pair must have two members");
    return members;
}

export async function prepareCompPair(compId: string, ids: string[]) {
    const ordered = [...ids].sort();
    const digest = createHash("sha256").update(JSON.stringify([compId, ...ordered])).digest("hex");
    const pairId = `pair_${compId.slice(5, 24)}_${digest.slice(0, 12)}`;
    await writeIfChanged("pair", pairId, { name: (await Promise.all(ordered.map(id => entryName(id, true)))).join(" and ") });
    const clubId = await findOwningClub(client, compId);
    if (clubId) await doUpsertRelation(pairId, clubId);
    for (const id of ordered) await doUpsertRelation(pairId, id, { role: "member" });
    return pairId;
}

async function entryName(id: string, firstNameOnly = false) {
    const type = id.startsWith("pair_") ? "pair" : "user";
    const name = String((await get(type, id))?.name ?? "").trim();
    return (firstNameOnly && type === "user" ? name.split(/\s+/)[0] : name) || "Player";
}

async function matchUserIds(players: Competitor[]) {
    return (await Promise.all(players.map(player => entryUsers(player.id)))).flat();
}

export function props(row: Row) {
    const { partitionKey, rowKey, etag, timestamp, ...attributes } = row;
    return attributes;
}

export async function mirrorEntry(row: Row) {
    await doUpsertEntity(row.rowKey, row.partitionKey, props(row));
}

async function remove(pk: string, rk: string) {
    try {
        await client.deleteEntity(pk, rk);
    } catch (error) {
        if (!hasStatus(error, 404)) throw error;
    }
}

export async function notify(
    context: InvocationContext, userIds: string[], exceptUserId: string | undefined,
    name: string, content: string, path: string, id: string,
) {
    try {
        await doSendPush({
            userIds, exceptUserId, heading: name, content, path, collapseId: id,
        }, context);
    } catch (error) {
        context.warn("Elim push delivery failed", errorDetails(error));
    }
}

async function links(id: string, ...types: string[]): Promise<Row[]> {
    const rows: Row[] = [];
    for await (const row of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${id}` },
    })) {
        if (types.some(type => row.rowKey.startsWith(`${type}_`))) rows.push({ ...row, partitionKey: id, rowKey: row.rowKey });
    }
    return rows;
}

function sameAttributes(row: Row | undefined, attributes: Record<string, unknown>) {
    if (!row) return false;
    const current = props(row);
    return Object.keys(current).length === Object.keys(attributes).length &&
        Object.entries(attributes).every(([name, value]) => current[name] === value);
}

async function writeIfChanged(pk: string, rk: string, attributes: Record<string, unknown>) {
    if (!sameAttributes(await get(pk, rk), attributes))
        await doUpsertEntity(pk, rk, attributes);
}

type Competitor = { id: string; slot: number; result?: string; score?: number | string };

function competitors(rows: Row[]): Competitor[] {
    return rows.filter(row => row.slot === 1 || row.slot === 2).map(row => ({
        id: row.rowKey,
        slot: Number(row.slot),
        ...(typeof row.result === "string" ? { result: row.result } : {}),
        ...((typeof row.score === "number" || typeof row.score === "string") ? { score: row.score } : {}),
    }));
}

function assignedPlayers(first: string, second: string): Competitor[] {
    return [first, second].flatMap((id, i) => id ? [{ id, slot: i + 1 }] : []);
}

async function writeCompetitors(matchId: string, players: Competitor[]) {
    const previous = await entryLinks(matchId);
    const records = (await Promise.all(players.map(async ({ id, ...attributes }) => {
        const side: Row = { partitionKey: matchId, rowKey: id, role: "competitor", ...attributes };
        if (!id.startsWith("pair_")) return [side];
        const { slot, ...outcome } = attributes;
        const members = await entryUsers(id);
        return [side, ...members.map(rowKey => ({
            partitionKey: matchId, rowKey, role: "participant", ...outcome,
        }))];
    }))).flat();
    for (const row of previous) {
        if (records.some(record => record.rowKey === row.rowKey)) continue;
        // Remove the reverse first so an interrupted removal can still be retried.
        await remove(row.rowKey, matchId);
        await remove(matchId, row.rowKey);
    }
    const updates: TransactionAction[] = records
        .filter(row => !sameAttributes(previous.find(old => old.rowKey === row.rowKey), props(row)))
        .map(row => ["upsert", row, "Replace"]);
    if (updates.length) await client.submitTransaction(updates);
    for (const row of records)
        await writeIfChanged(row.rowKey, matchId, props(row));
}

function winnerOf(players: Competitor[]) {
    return players.find(player => player.result === "winner" || player.result === "bye")?.id ?? "";
}

async function projectMatch(matchId: string, label: string, players: Competitor[], open = true) {
    const bye = players.some(player => player.result === "bye");
    let name = `${label} Pending`;
    if (players.length === 2 || bye) {
        const names = await Promise.all(players.map(player => entryName(player.id)));
        name = bye ? `${names[0]} (bye)` : names.join(" vs ");
    }
    await writeCompetitors(matchId, players);
    const state = bye ? "bye" : winnerOf(players) ? "complete" : players.length === 2 && open ? "active" : "waiting";
    const match = await get("match", matchId);
    const booking = Object.fromEntries(Object.entries(match ?? {}).filter(([key]) => key.startsWith("court_booking_")));
    const attributes = { name, state, ...booking };
    if (!sameAttributes(match, attributes)) await doUpsertEntity("match", matchId, attributes);
    if (state === "complete") await purgeBooking(matchId, match?.court_booking_reference);
}

async function prepareDrawMatch(
    compId: string, round: number, position: number, label: string,
    players: Competitor[], clubId: string | undefined, open = true,
) {
    const matchId = elimBracketId("match", compId, round, position);
    // The match row is committed last so an interrupted projection can resume.
    const existing = await get("match", matchId);
    if (existing && sameAttributes(existing, { name: existing.name, state: existing.state }))
        return;
    if (clubId) await doUpsertRelation(matchId, clubId);
    await doUpsertRelation(compId, matchId);
    await doUpsertRelation(elimBracketId("round", compId, round), matchId, { bracket_match: position });
    await projectMatch(matchId, label, players, open);
}

async function startRoundRobin(comp: Row, entrants: Row[], renewGuard: () => Promise<void>, clubId?: string) {
    const id = comp.rowKey;
    const schedule = roundRobinDraw(entrants.map(row => row.rowKey));
    for (const [index, round] of schedule.entries()) {
        const number = index + 1;
        const roundId = elimBracketId("round", id, number);
        const label = `Round ${number}`;
        await renewGuard();
        await writeIfChanged("round", roundId, { name: label });
        if (clubId) await doUpsertRelation(roundId, clubId);
        await doUpsertRelation(id, roundId, { bracket_round: number });
        if (round.bye) await doUpsertRelation(roundId, round.bye, { role: "bye" });
        // Wait for every in-flight write before releasing the comp guard on failure.
        for (let offset = 0; offset < round.matches.length; offset += 8) {
            await renewGuard();
            const batch = await Promise.allSettled(round.matches.slice(offset, offset + 8)
                .map(([first, second], i) => prepareDrawMatch(
                    id, number, offset + i + 1, label, assignedPlayers(first, second), clubId, index === 0,
                )));
            for (const result of batch)
                if (result.status === "rejected") throw result.reason;
        }
    }
}

export async function startDraw(elim: Row, entrants: Row[], renewGuard: () => Promise<void>) {
    const id = elim.rowKey;
    const clubId = await findOwningClub(client, id);
    if (elim.comp_system === "round_robin") {
        await startRoundRobin(elim, entrants, renewGuard, clubId);
        await updateComp(id, { state: "active", draw_notifications_pending: true }, ["draw_version"]);
        return;
    }
    const { rounds, slots } = elimDraw(id, entrants.map(row => ({
        id: row.rowKey, seed: Number(row.seed ?? 0),
    })));
    const winners = new Map<string, string>();
    for (let round = 1; round <= rounds; round++) {
        const roundId = elimBracketId("round", id, round);
        const label = elimRoundName(round, rounds);
        await writeIfChanged("round", roundId, { name: `Round ${round}` });
        if (clubId) await doUpsertRelation(roundId, clubId);
        await doUpsertRelation(id, roundId, { bracket_round: round });
        for (let position = 1; position <= 2 ** (rounds - round); position++) {
            await renewGuard();
            const matchId = elimBracketId("match", id, round, position);
            const [first, second] = round === 1
                ? [slots[2 * position - 2], slots[2 * position - 1]]
                : [2 * position - 1, 2 * position].map(feeder =>
                    winners.get(elimBracketId("match", id, round - 1, feeder)) ?? "");
            const players = assignedPlayers(first, second);
            if (round === 1 && players.length === 1) {
                players[0].result = "bye";
                winners.set(matchId, players[0].id);
            }
            await prepareDrawMatch(id, round, position, label, players, clubId);
        }
    }
    await updateComp(id, { state: "active", draw_notifications_pending: true }, ["draw_version"]);
}

async function notifyDrawnMatch(matchId: string, context: InvocationContext) {
    const match = await get("match", matchId);
    if (match?.state !== "active") return;
    const players = competitors(await entryLinks(matchId));
    if (players.length !== 2) return;
    await notify(context, await matchUserIds(players), undefined, String(match.name),
        "You're up. Your next competition match is drawn.", `match/${matchId}`, matchId);
}

export async function publishDraw(id: string, context: InvocationContext, renewGuard: () => Promise<void>) {
    await doGuidsToPrivate();
    const comp = await get("comp", id);
    if (comp?.draw_notifications_pending !== true) return;
    const parent = comp.comp_system === "round_robin" ? elimBracketId("round", id, 1) : id;
    for (const match of await links(parent, "match")) {
        await renewGuard();
        await notifyDrawnMatch(match.rowKey, context);
    }
    await updateComp(id, {}, ["draw_notifications_pending"]);
}

async function updateComp(id: string, changes: Record<string, unknown>, removeFields: string[]) {
    const current = await get("comp", id);
    if (!current) throw new Error("Competition is missing");
    const attributes = props(current);
    for (const name of removeFields) delete attributes[name];
    await client.updateEntity({
        partitionKey: "comp", rowKey: id, ...attributes, ...changes,
    }, "Replace", { etag: current.etag });
}

async function matchPlacement(compId: string, matchId: string) {
    const roundLinks = await links(compId, "round");
    const [matchRound] = await links(matchId, "round");
    const round = roundLinks.find(link => link.rowKey === matchRound?.rowKey);
    if (!round || !matchRound) throw new Error("Competition match is missing its round");
    return {
        round: Number(round.bracket_round),
        position: Number(matchRound.bracket_match),
        rounds: roundLinks.length,
    };
}

type PendingResult = {
    matchId: string;
    players: Competitor[];
    action: string;
    excludeUser?: string;
    drawnMatchId?: string;
    openedRoundId?: string;
};

function legacyPlayers(match: Row): Competitor[] {
    return assignedPlayers(String(match.first_id ?? ""), String(match.second_id ?? "")).map(player => {
        const score = player.slot === 1 ? match.first_score : match.second_score;
        const result = match.is_bye || match.state === "bye" ? "bye"
            : match.winner_id === player.id ? "winner"
            : match.winner_id ? (match.is_walkover ? "walkover" : match.is_forfeit ? "forfeiter" : "loser")
            : undefined;
        return {
            ...player, ...(result ? { result } : {}),
            ...(typeof score === "number" ? { score } : {}),
        };
    });
}

// The legacy marker is removed last so a partial conversion can resume under the same guard.
export async function migrateComp(elim: Row, renewGuard: () => Promise<void>) {
    if (elim.competition_type === undefined) return;
    const id = elim.rowKey;
    if (elim.state !== "drawing") {
        for (const roundLink of await links(id, "round")) {
            await renewGuard();
            const round = await get("round", roundLink.rowKey);
            if (!round) throw new Error("Competition round is missing");
            if (round.bracket_round !== undefined) {
                await doUpsertRelation(id, round.rowKey, { bracket_round: round.bracket_round });
                await doUpsertEntity("round", round.rowKey, { name: `Round ${round.bracket_round}` });
            }
            for (const matchLink of await links(round.rowKey, "match")) {
                await renewGuard();
                const match = await get("match", matchLink.rowKey);
                if (!match) throw new Error("Competition match is missing");
                if (match.bracket_match === undefined) continue;
                const players = legacyPlayers(match);
                if (match.result_pending === true) {
                    const pending: PendingResult = {
                        matchId: match.rowKey, players, action: String(match.result_action),
                        excludeUser: String(match.result_exclude_user ?? "") || undefined,
                    };
                    await updateComp(id, { pending_result: JSON.stringify(pending) }, []);
                }
                await doUpsertRelation(round.rowKey, match.rowKey, { bracket_match: match.bracket_match });
                await writeCompetitors(match.rowKey, players);
                await doUpsertEntity("match", match.rowKey, { name: match.name, state: match.state });
            }
        }
    }
    await updateComp(id, {
        comp_system: elim.comp_system ?? elim.competition_type,
        format: elim.format ?? "singles",
        match_format: elim.match_format ?? "super_set",
    }, ["competition_type", "rounds", "champion_id", "pending_match_id",
        ...(elim.state === "drawing" ? [] : ["draw_version"])]);
}

async function advanceRoundRobin(id: string, round: number, rounds: number, pending: PendingResult) {
    if (!pending.openedRoundId) {
        const matches = await links(elimBracketId("round", id, round), "match");
        const allComplete = (await Promise.all(matches.map(link => get("match", link.rowKey))))
            .every(match => match?.state === "complete");
        if (!allComplete) return;
        if (round === rounds) {
            await updateComp(id, { state: "complete" }, []);
            return;
        }
        const next = elimBracketId("round", id, round + 1);
        const nextMatches = await links(next, "match");
        const states = await Promise.all(nextMatches.map(link => get("match", link.rowKey)));
        if (!states.some(match => match?.state === "waiting")) return;
        pending.openedRoundId = next;
        await updateComp(id, { pending_result: JSON.stringify(pending) }, []);
    }
    for (const link of await links(pending.openedRoundId, "match")) {
        const match = await get("match", link.rowKey);
        if (match?.state === "waiting")
            await writeIfChanged("match", link.rowKey, { name: match.name, state: "active" });
    }
}

export async function repairResult(id: string, pending: PendingResult, context: InvocationContext) {
    const { matchId, players } = pending;
    const { round, position, rounds } = await matchPlacement(id, matchId);
    const roundRobin = (await get("comp", id))?.comp_system === "round_robin";
    await projectMatch(matchId, roundRobin ? `Round ${round}` : elimRoundName(round, rounds), players);
    if (roundRobin) {
        await advanceRoundRobin(id, round, rounds, pending);
    } else if (round === rounds) {
        await updateComp(id, { state: "complete" }, []);
    } else {
        const nextPosition = Math.ceil(position / 2);
        const nextId = elimBracketId("match", id, round + 1, nextPosition);
        const feeders = await Promise.all([2 * nextPosition - 1, 2 * nextPosition].map(async feeder =>
            winnerOf(competitors(await entryLinks(elimBracketId("match", id, round, feeder))))
        ));
        const nextPlayers = assignedPlayers(feeders[0], feeders[1]);
        if (nextPlayers.length === 2 && !pending.drawnMatchId &&
            (await get("match", nextId))?.state !== "active") {
            // Record the transition before writing the active match. If
            // publishing is interrupted, recovery still knows what to notify.
            pending.drawnMatchId = nextId;
            await updateComp(id, { pending_result: JSON.stringify(pending) }, []);
        }
        await projectMatch(nextId, elimRoundName(round + 1, rounds), nextPlayers);
    }
    await doGuidsToPrivate();
    if (pending.drawnMatchId) await notifyDrawnMatch(pending.drawnMatchId, context);
    if (pending.openedRoundId)
        for (const link of await links(pending.openedRoundId, "match"))
            await notifyDrawnMatch(link.rowKey, context);
    const match = await get("match", matchId);
    const callerName = await notificationName(client, pending.excludeUser);
    const notice = pending.action === "forfeit" ? `${callerName} has forfeited the match`
        : pending.action === "walkover" ? "A walkover was recorded"
        : pending.action === "correct" ? `${callerName} has updated the match score`
        : `${callerName} has submitted match scores`;
    await notify(context, await matchUserIds(players), pending.excludeUser,
        String(match?.name), notice, `match/${matchId}`, matchId);
    await updateComp(id, {}, ["pending_result"]);
}

export async function score(
    elim: Row, matchId: string, caller: string, admin: boolean,
    action: string, data: Record<string, unknown>, context: InvocationContext,
) {
    const id = elim.rowKey;
    if (!["active", "complete"].includes(String(elim.state)))
        return reply(409, "Scoring opens when the draw is ready");
    if (!matchId.startsWith("match_") || !(await get(id, matchId)))
        return reply(404, "Competition match not found");
    const match = await get("match", matchId);
    if (!match) return reply(404, "Competition match not found");
    const players = competitors(await entryLinks(matchId)).sort((a, b) => a.slot - b.slot);
    const [first, second] = players;
    const sides = await Promise.all(players.map(player => entryUsers(player.id)));
    const sideIndex = isSystemAdmin() ? players.findIndex(p => p.id === data.forfeiter_id) : sides.findIndex(side => side.includes(caller));
    const playing = sideIndex !== -1;
    const forfeit = action === "forfeit";
    if (action === "correct" && !admin)
        return reply(403, "Only a competition admin can correct scores");
    if (forfeit && !playing)
        return reply(403, "Only a player in this match can forfeit");
    if (!admin && !playing)
        return reply(403, "Only a player or a competition admin can submit the score");
    if (match.state === "bye" || !first || !second)
        return reply(409, "This match is not ready for a result");
    if (data.first_id !== first.id || data.second_id !== second.id)
        return reply(409, "The players changed. Refresh the match and try again");

    const { maxGames, maxSets } = matchFormatRules(elim.match_format);
    const games = (score: unknown): number[] | undefined => {
        const values = Array.isArray(score) ? score : [score];
        if (values.length < 1 || values.length > maxSets ||
            !values.every(value => Number.isInteger(value) && value >= 0 && value <= maxGames))
            return;
        return values as number[];
    };
    const a = forfeit ? [] : games(data.first_score);
    const b = forfeit ? [] : games(data.second_score);
    if (!a || !b || a.length !== b.length)
        return reply(400, `Enter whole numbers from 0 to ${maxGames} for both sides in each set played`);
    if (!forfeit && elim.match_format === "single_set" && !isSingleSetResult(a, b))
        return reply(400, "Enter a completed single set score (6–0 to 6–4, 7–5 or 7–6)");
    const firstWon = setsWon(a, b);
    const secondWon = setsWon(b, a);
    if (!forfeit && firstWon === secondWon)
        return reply(400, "The score must decide a winner");
    const winner = forfeit ? (sideIndex === 0 ? second.id : first.id)
        : firstWon > secondWon ? first.id : second.id;
    const scores = [a, b].map(values => values.length === 1 ? values[0] : values.join(","));
    const updated = players.map(player => ({
        id: player.id, slot: player.slot,
        result: player.id === winner ? "winner" : forfeit ? "forfeiter" : "loser",
        ...(forfeit ? {} : { score: scores[player.slot - 1] }),
    }));
    if (updated.every((player, index) =>
        player.result === players[index].result && player.score === players[index].score
    )) {
        await doGuidsToPrivate();
        return reply(200, "Result already recorded", matchId);
    }
    if (action === "correct" && match.state !== "complete")
        return reply(409, "Enter the initial score first");
    if (match.state === "complete" && action !== "correct")
        return reply(409, "This match already has a result");
    if (elim.comp_system === "round_robin") {
        if (elim.state === "complete" && action === "correct")
            return reply(409, "The round robin is complete");
        if (match.state === "waiting")
            return reply(409, "This round has not opened yet");
    } else {
        const { round, position, rounds } = await matchPlacement(id, matchId);
        const next = round < rounds
            ? await get("match", elimBracketId("match", id, round + 1, Math.ceil(position / 2)))
            : undefined;
        if (next?.state === "complete")
            return reply(409, "The next match already has a recorded result");
    }

    // Persist the intended result before changing any relations. A retry can
    // replay the projection, including the inverse links and the next match.
    const pending: PendingResult = {
        matchId, players: updated, action, excludeUser: caller,
    };
    await updateComp(id, { pending_result: JSON.stringify(pending) }, []);
    await repairResult(id, pending, context);
    const message = forfeit ? "Match forfeited" : action === "correct" ? "Match score corrected" : "Match score submitted";
    return reply(200, message, matchId);
}

export type CompRequest = {
    id: string;
    elim: Row;
    caller: string;
    user: Row;
    data: Record<string, unknown>;
    members: Row[];
    mine?: Row;
    admin: boolean;
    renewGuard: () => Promise<void>;
};

export async function withComp(request: HttpRequest, context: InvocationContext, run: (input: CompRequest) => Promise<HttpResponseInit>): Promise<HttpResponseInit> {
    let body;
    try {
        body = (await request.json()) as {
            caller_id?: string; device_id?: string; signature?: string;
            data?: Record<string, unknown>;
        };
    } catch {
        return reply(400, "The request could not be read. Please try again");
    }
    const { caller_id: caller, device_id, signature, data = {} } = body ?? {};
    if (!data || typeof data !== "object" || Array.isArray(data)
        || typeof caller !== "string" || (!caller.startsWith("bot_") && typeof device_id !== "string") || typeof signature !== "string")
        return reply(400, "The competition request could not be verified");
    try {
        await doSignatureVerification({ body, callerId: caller, deviceId: device_id, signature, url: request.url }, context);
    } catch (error) {
        return signatureFailure(error);
    }
    return withCompetitionMember(request.params.comp_id, caller, data, run);
}

// Internal callers have already verified the account owner.
export async function withCompetitionMember(
    id: string, caller: string, data: Record<string, unknown>, run: (input: CompRequest) => Promise<HttpResponseInit>
): Promise<HttpResponseInit> {
    const user = isSystemAdmin() ? { partitionKey: "bot", rowKey: caller, name: "Bot" } : caller.startsWith("user_") ? await get("user", caller) : undefined;
    if (!user) return reply(403, "A user account is required");
    if (!id?.startsWith("comp_")) return reply(400, "Select a competition");
    const elim = await get("comp", id);
    if (isArchived(elim)) return archivedResponse("competition");
    if (!elim) return reply(404, "Competition not found");
    if (!["elimination", "round_robin"].some(system => system === (elim.comp_system ?? elim.competition_type)))
        return reply(409, "Choose a supported competition type");
    if (elim.state === "pending") return reply(409, "The competition is awaiting club approval");
    if (elim.state === "rejected") return reply(409, "The competition request was rejected");
    const leaseLength = 300_000;
    let guard = Date.now() + leaseLength;
    if (Number(elim.operation_guard ?? 0) > Date.now())
        return reply(409, "Another competition action is in progress. Try again shortly");
    try {
        await client.updateEntity({
            partitionKey: "comp", rowKey: id, operation_guard: guard,
        }, "Merge", { etag: elim.etag });
    } catch (error) {
        if (hasStatus(error, 412)) return reply(409, "The competition changed. Refresh and try again");
        throw error;
    }

    async function renewGuard() {
        if (guard - Date.now() > 60_000) return;
        const current = await get("comp", id);
        if (current?.operation_guard !== guard)
            throw new Error("The competition operation expired. Please retry");
        const renewed = Date.now() + leaseLength;
        await client.updateEntity({
            partitionKey: "comp", rowKey: id, operation_guard: renewed,
        }, "Merge", { etag: current.etag });
        guard = renewed;
    }

    try {
        const members = await entryLinks(id);
        const mine = members.find(row => row.rowKey === caller);
        return await run({ id, elim, caller, user, data, members, mine, admin: isSystemAdmin() || isAdmin(mine), renewGuard });
    } finally {
        const current = await get("comp", id);
        if (current?.operation_guard === guard) {
            const { operation_guard, ...attributes } = props(current);
            await client.updateEntity({
                partitionKey: "comp", rowKey: id, ...attributes,
            }, "Replace", { etag: current.etag });
        }
    }
}

export async function withOpenComp(
    request: HttpRequest, context: InvocationContext,
    adminOnly: boolean,
    run: (input: CompRequest) => Promise<HttpResponseInit>,
) {
    return withComp(request, context, async (input) => {
        if (adminOnly && !input.admin)
            return reply(403, "Only a competition administrator can perform this action");
        await migrateComp(input.elim, input.renewGuard);
        if (input.elim.state !== "open") return reply(409, "Entries and seeding are closed");
        return run(input);
    });
}

export async function saveMembership(id: string, changed: Map<string, Record<string, unknown>>) {
    const updates: TransactionAction[] = [...changed].map(([rowKey, values]) =>
        ["upsert", { partitionKey: id, rowKey, ...values }, "Replace"]);
    await client.submitTransaction(updates);
    // Refresh all mirrors so the next request can repair interrupted writes.
    for (const row of await entryLinks(id)) await mirrorEntry(row);
    await doGuidsToPrivate();
}

export function clearSeed(members: Row[], member: Row, extra: Record<string, unknown> = {}) {
    const rank = Number(member.seed ?? 0);
    const changed = new Map<string, Record<string, unknown>>();
    for (const lower of members.filter(row =>
        row.is_participant === true && rank > 0 && Number(row.seed) > rank
    )) {
        changed.set(lower.rowKey, { ...props(lower), seed: Number(lower.seed) - 1 });
    }
    changed.set(member.rowKey, { ...props(member), seed: 0, ...extra });
    return changed;
}

export async function withCompResult(
    request: HttpRequest, context: InvocationContext,
    run: (input: CompRequest) => Promise<HttpResponseInit>,
) {
    return withComp(request, context, async (input) => {
        if (!input.admin && !isParticipant(input.mine))
            return reply(403, "Only an entrant or a competition admin can submit scores");
        await migrateComp(input.elim, input.renewGuard);
        const current = (await get("comp", input.id))!;
        if (current.draw_notifications_pending === true)
            await publishDraw(input.id, context, input.renewGuard);
        if (typeof current.pending_result === "string")
            await repairResult(input.id, JSON.parse(current.pending_result), context);
        if (typeof input.data.match_id === "string") recordTarget(input.data.match_id);
        return run({ ...input, elim: (await get("comp", input.id))! });
    });
}
