import { app, type HttpRequest, type InvocationContext } from "@azure/functions";
import { client, get, relations, reply, signedEntityRequest } from "../services/clubEntityRequests";
import { doClubForOrigin } from "../services/doClubForOrigin";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doSendPush } from "../services/doSendPush";
import { doNewGuid } from "../services/doNewGuid";
import { doUpsertEntity } from "../services/doUpsertEntity";
import { doUpsertRelation } from "../services/doUpsertRelation";
import { drawDivisions, leagueIdFor, leagueMatchWindow, leagueRoundMs, leagueRounds, leagueSeasonClosed, type LeaguePlayer } from "../services/leagueSchedule";
import { advanceLeagueMatch } from "../services/advanceLeagueSchedule";
import { isMatchFormat, isSingleSetResult, matchFormatRules, setsWon } from "../services/matchFormats";

const typeOf = (id: string) => id.split("_", 1)[0];

async function saveMatchResult(match: NonNullable<Awaited<ReturnType<typeof get>>>, winner: number,
    played: boolean, scores: (number | string)[]) {
    await client.updateEntity({ partitionKey: "match", rowKey: match.rowKey,
        pending_league_result: JSON.stringify({ winner, played, scores }) }, "Merge", { etag: match.etag });
    const sides = [String(match.first_id), String(match.second_id)];
    for (const [index, id] of sides.entries()) {
        const result = winner < 0 ? "unplayed" : index === winner ? "winner" : played ? "loser" : "forfeiter";
        const outcome = { result, ...(played ? { score: scores[index] } : {}) };
        await doUpsertRelation(match.rowKey, id, { role: "competitor", slot: index + 1, ...outcome });
        if (typeOf(id) === "pair") {
            for (const member of await relations(id)) {
                if (member.role === "member") await doUpsertRelation(match.rowKey, member.rowKey,
                    { role: "participant", slot: index + 1, competitor_id: id, ...outcome });
            }
        }
    }
    await client.updateEntity({
        partitionKey: "match", rowKey: match.rowKey, state: "complete", pending_league_result: "", played, is_walkover: !played && winner >= 0,
        winner_pair: winner < 0 ? "" : String(winner === 0 ? match.first_pair : match.second_pair)
    }, "Merge");
}

async function drawSeason(leagueId: string, seasonId: string, roster: LeaguePlayer[], legacyStart: number | undefined, format: string, small: boolean, renew: () => Promise<void>) {
    const divisions = drawDivisions(roster, seasonId, small);
    const names = new Map(await Promise.all(roster.map(async ({ id }) => [id, String((await get("user", id))?.name ?? "Player")] as const)));
    const schedule = divisions.map((division, index) => {
        const pairs = division.map((users, position) => {
            const id = leagueIdFor("pair", seasonId, `${index}:${position}`);
            return { id, users, name: users.map(user => names.get(user.id)?.split(" ")[0]).join(" and ") };
        });
        return { pairs, rounds: leagueRounds(pairs) };
    });
    for (const [index, { pairs, rounds }] of schedule.entries()) {
        for (const pair of pairs) {
            await doUpsertEntity("pair", pair.id, { name: pair.name, league_id: leagueId, season_id: seasonId });
            await doUpsertRelation(seasonId, pair.id, { division: index + 1, points: 0, played: 0 });
            for (const player of pair.users) await doUpsertRelation(pair.id, player.id, { role: "member" });
        }
        for (const [round, fixtures] of rounds.entries()) {
            for (const [first, second] of fixtures) {
                await renew();
                const matches = [
                    { sides: [first.id, second.id], labels: [first.name, second.name], points: 2 },
                    ...first.users.flatMap(a => second.users.map(b =>
                        ({ sides: [a.id, b.id], labels: [names.get(a.id), names.get(b.id)], points: 1 })))
                ];
                const results = await Promise.allSettled(matches.map(async (match, position) => {
                    const id = leagueIdFor("match", seasonId, `${first.id}:${second.id}:${position}`);
                    await doUpsertRelation(seasonId, id);
                    await doUpsertRelation(leagueId, id);
                    for (const [slot, side] of match.sides.entries()) {
                        await doUpsertRelation(id, side, { role: "competitor", slot: slot + 1 });
                        if (match.points === 2) {
                            for (const member of (slot === 0 ? first : second).users)
                                await doUpsertRelation(id, member.id, { role: "participant", slot: slot + 1, competitor_id: side });
                        }
                    }
                    await doUpsertEntity("match", id, {
                        name: match.labels.join(" vs "), state: legacyStart === undefined ? "pending" : "waiting", match_format: format,
                        first_id: match.sides[0], second_id: match.sides[1], first_pair: first.id, second_pair: second.id,
                        division: index + 1, round: round + 1,
                        ...(legacyStart !== undefined ? { release_at: legacyStart + round * leagueRoundMs } : {}),
                        season_id: seasonId, league_points: match.points
                    });
                }));
                for (const result of results) if (result.status === "rejected") throw result.reason;
            }
        }
    }
    return Math.max(...schedule.map(division => division.rounds.length));
}

export async function leagueAction(request: HttpRequest, context: InvocationContext) {
    const signed = await signedEntityRequest(request, context, "league");
    if ("status" in signed) return signed;
    const { data, caller_id, notify } = signed;
    const action = request.params.action;
    const club = await doClubForOrigin(request.headers.get("origin") ?? "");
    if (!club) return reply(400, "Open your club website to manage a league");
    if (action === "create" && !request.params.league_id) {
        const name = typeof data.name === "string" ? data.name.trim() : "";
        if (!name || name.length > 80 || !isMatchFormat(data.match_format))
            return reply(400, "Enter a league name and choose a match format");
        const canApprove = (await get(club.clubId, caller_id))?.is_admin === true;
        const id = doNewGuid("league");
        await doUpsertRelation(club.clubId, id);
        await doUpsertRelation(id, caller_id, { is_admin: true });
        await doUpsertEntity("league", id, { name, state: canApprove ? "active" : "pending", match_format: data.match_format });
        await doGuidsToPrivate(club.clubId);
        if (!canApprove) {
            const admins = (await relations(club.clubId)).filter(row => row.is_admin === true).map(row => row.rowKey);
            await notify(admins, name, "A league is awaiting club approval", id);
        }
        return reply(200, canApprove ? "League created" : "League requested", id);
    }
    const id = request.params.league_id;
    const league = id && await get("league", id);
    if (!id || !league || !await get(club.clubId, id)) return reply(404, "League not found");
    if (action === "activate") {
        if (!(await get(club.clubId, caller_id))?.is_admin)
            return reply(403, "Only a club admin can approve this league");
        await client.updateEntity({ partitionKey: "league", rowKey: id, state: "active" }, "Merge");
        await doGuidsToPrivate(club.clubId);
        return reply(200, "League approved", id);
    }
    if (league.state !== "active") return reply(409, "This league is awaiting club approval");
    const membership = await get(id, caller_id);
    const admin = membership?.is_admin === true;
    if (!admin && !["join", "leave", "score"].includes(action))
        return reply(403, "Only a league admin can do this");

    const leaseMs = 120_000;
    let guard = Date.now() + leaseMs;
    if (Number(league.operation_guard ?? 0) > Date.now()) return reply(409, "Another league action is in progress");
    try {
        await client.updateEntity({ partitionKey: "league", rowKey: id, operation_guard: guard }, "Merge", { etag: league.etag });
    } catch (error: any) {
        if (error.statusCode === 412) return reply(409, "Another league action is in progress");
        throw error;
    }
    const renew = async () => {
        if (guard - Date.now() > leaseMs / 2) return;
        const row = await get("league", id);
        if (row?.operation_guard !== guard || guard <= Date.now()) throw new Error("League operation lease expired");
        const next = Date.now() + leaseMs;
        await client.updateEntity({ partitionKey: "league", rowKey: id, operation_guard: next }, "Merge", { etag: row.etag });
        guard = next;
    };
    try {
        const season = typeof league.season_id === "string" ? await get("season", league.season_id) : undefined;
        if (["join", "leave", "accept", "reject"].includes(action)) {
            if (season?.state === "drawing") return reply(409, "The season draw is in progress");
            const review = action === "accept" || action === "reject";
            const entrant = review ? data.user_id : caller_id;
            if (typeof entrant !== "string" || !entrant.startsWith("user_"))
                return reply(400, "Choose a league entrant");
            const existing = review ? await get(id, entrant) : membership;
            if (review && existing?.state !== "pending") {
                if (existing?.state !== (action === "accept" ? "accepted" : "left"))
                    return reply(409, "This entrant has no pending join request");
            } else if (action !== "join" || existing?.is_participant !== true) {
                await doUpsertRelation(id, entrant, {
                    ...(existing?.is_admin === true ? { is_admin: true } : {}),
                    state: action === "join" ? "pending" : action === "accept" ? "accepted" : "left",
                    is_participant: action === "accept",
                    division: Number(existing?.division ?? 0), previous_partner: String(existing?.previous_partner ?? "")
                });
            }
        } else if (action === "start") {
            if (season?.state === "active") {
                await doGuidsToPrivate(club.clubId);
                return reply(200, "Season already started", id);
            }
            const seasonId = season?.state === "drawing" ? season.rowKey : doNewGuid("season");
            let roster: LeaguePlayer[];
            const legacyStart = season?.state === "drawing" && season.small_divisions !== true ? Number(season.start_at) : undefined;
            if (season?.state === "drawing") {
                roster = JSON.parse(String(season.roster));
            } else {
                const members = (await relations(id)).filter(row => row.rowKey.startsWith("user_") && row.is_participant === true);
                const reserve = data.reserve_id;
                if (members.length === 10 || members.length === 11)
                    return reply(400, "Five pairs cannot form divisions of three or four. Adjust the accepted roster.");
                if (members.length % 2 && !members.some(row => row.rowKey === reserve))
                    return reply(400, "Choose a reserve player for the odd roster");
                roster = members.filter(row => members.length % 2 === 0 || row.rowKey !== reserve)
                    .map(row => ({ id: row.rowKey, division: Number(row.division) || Number.MAX_SAFE_INTEGER,
                        previous: String(row.previous_partner ?? "") }));
                if (roster.length < 6) return reply(400, "At least six players are needed");
                const number = Number(season?.number ?? 0) + 1;
                await doUpsertEntity("season", seasonId, {
                    name: `Season ${number}`, number, league_id: id, state: "drawing", small_divisions: true,
                    start_at: Date.now(), roster: JSON.stringify(roster)
                });
                await doUpsertRelation(id, seasonId);
                await client.updateEntity({ partitionKey: "league", rowKey: id, season_id: seasonId }, "Merge");
            }
            const roundCount = await drawSeason(id, seasonId, roster, legacyStart, String(league.match_format),
                season?.state !== "drawing" || season.small_divisions === true, renew);
            await client.updateEntity({ partitionKey: "season", rowKey: seasonId, state: "active", round_count: roundCount,
                ...(legacyStart !== undefined ? { closes_at: legacyStart + roundCount * leagueRoundMs } : {}), roster: "" }, "Merge");
        } else if (action === "score") {
            if (season?.state !== "active" || typeof data.match_id !== "string")
                return reply(409, "No active season for this match");
            const match = await get("match", data.match_id);
            if (!match || match.season_id !== season.rowKey || !await get(id, match.rowKey))
                return reply(404, "League match not found");

            const sideLinks = await relations(match.rowKey);
            const isPlayer = sideLinks.some(row => row.rowKey === caller_id &&
                (row.role === "competitor" || row.role === "participant"));
            if (!admin && !isPlayer) return reply(403, "Only a participant can submit a result");
            if (match.pending_league_result) {
                const pending = JSON.parse(String(match.pending_league_result));
                await saveMatchResult(match, pending.winner, pending.played, pending.scores);
                await doGuidsToPrivate(club.clubId);
                return reply(200, "Pending result recorded", match.rowKey);
            }
            const oldResult = match.state === "complete";
            const now = Date.now();
            const window = leagueMatchWindow(season, match, now);
            if (match.state === "incomplete" || (!oldResult && window.closed)) {
                if (await advanceLeagueMatch(client, season, match, now)) await doGuidsToPrivate(club.clubId);
                return reply(409, "This match is incomplete. Its three-week scoring window has closed");
            }
            if (!oldResult && (match.state !== "active" || !window.opened))
                return reply(409, "This round has not opened");
            const { maxGames, maxSets } = matchFormatRules(match.match_format);
            const a = data.first_score, b = data.second_score;
            if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length ||
                a.length > maxSets || [...a, ...b].some(score => !Number.isInteger(score) || score < 0 || score > maxGames) ||
                (match.match_format === "single_set" && !isSingleSetResult(a, b)) || setsWon(a, b) === setsWon(b, a))
                return reply(400, "Enter a valid score that decides a winner");
            const scores = [a, b].map(score => score.length === 1 ? score[0] : score.join(","));
            if (oldResult && !admin) {
                if (match.played !== true || scores.some((score, index) =>
                    sideLinks.find(row => row.role === "competitor" && row.slot === index + 1)?.score !== score))
                    return reply(403, "Only a league admin can correct a recorded score");
            } else {
                await saveMatchResult(match, setsWon(a, b) > setsWon(b, a) ? 0 : 1, true, scores);
            }
            await doGuidsToPrivate(club.clubId);
            if (!oldResult) {
                try {
                    await doSendPush({
                        userIds: sideLinks.filter(row => row.rowKey.startsWith("user_") &&
                            (row.role === "competitor" || row.role === "participant")).map(row => row.rowKey),
                        exceptUserId: caller_id,
                        heading: String(match.name),
                        content: "A league match result was recorded",
                        path: `match/${match.rowKey}`, collapseId: match.rowKey
                    }, context);
                } catch (error) {
                    context.warn("League result notification failed", error);
                }
            }
            return reply(200, "Result recorded", match.rowKey);
        } else if (action === "end") {
            if (season?.state === "complete") {
                await doGuidsToPrivate(club.clubId);
                return reply(200, "Season already ended", id);
            }
            if (season?.state !== "active" || !leagueSeasonClosed(season, Date.now()))
                return reply(409, "Wait until the season deadline");
            const links = await relations(season.rowKey);
            const matchIds = links.filter(row => typeOf(row.rowKey) === "match").map(row => row.rowKey);
            const matches = [];
            for (let offset = 0; offset < matchIds.length; offset += 16) {
                await renew();
                const batch = await Promise.all(matchIds.slice(offset, offset + 16).map(matchId => get("match", matchId)));
                for (const match of batch) {
                    if (match?.pending_league_result) {
                        const pending = JSON.parse(String(match.pending_league_result));
                        await saveMatchResult(match, pending.winner, pending.played, pending.scores);
                        matches.push(await get("match", match.rowKey));
                    } else if (match && await advanceLeagueMatch(client, season, match, Date.now())) {
                        matches.push({ ...match, state: "incomplete" });
                    } else matches.push(match);
                }
            }
            if (matches.some(match => match?.state !== "complete" && match?.state !== "incomplete")) return reply(409, "Resolve all outstanding matches first");
            const pairs = links.filter(row => typeOf(row.rowKey) === "pair").map(row => ({
                id: row.rowKey, division: Number(row.division),
                points: matches.reduce((sum, match) => sum + (match?.winner_pair === row.rowKey ? Number(match.league_points) : 0), 0),
                played: matches.filter(match => match?.played === true && [match.first_pair, match.second_pair].includes(row.rowKey)).length
            }));
            const divisions = Math.max(...pairs.map(pair => pair.division));
            for (let division = 1; division <= divisions; division++) {
                const table = pairs.filter(pair => pair.division === division)
                    .sort((a, b) => b.points - a.points || b.played - a.played || a.id.localeCompare(b.id));
                for (const [position, pair] of table.entries()) {
                    await renew();
                    await doUpsertRelation(season.rowKey, pair.id, { division, rank: position + 1, points: pair.points, played: pair.played });
                    const members = (await relations(pair.id)).filter(row => row.role === "member");
                    const next = position === 0 && division > 1 ? division - 1
                        : position === table.length - 1 && division < divisions ? division + 1 : division;
                    for (const member of members) {
                        const entry = await get(id, member.rowKey);
                        await doUpsertRelation(id, member.rowKey, {
                            is_admin: entry?.is_admin === true, is_participant: entry?.is_participant === true,
                            division: next, previous_partner: members.find(row => row.rowKey !== member.rowKey)?.rowKey ?? ""
                        });
                    }
                }
            }
            await client.updateEntity({ partitionKey: "season", rowKey: season.rowKey, state: "complete" }, "Merge");
        } else return reply(404, "Unknown league action");

        await doGuidsToPrivate(club.clubId);
        return reply(200, "League updated", id);
    } finally {
        const row = await get("league", id);
        if (row?.operation_guard === guard) {
            await client.updateEntity({ partitionKey: "league", rowKey: id, operation_guard: 0 }, "Merge", { etag: row.etag })
                .catch(error => context.warn("Could not release league operation guard", error));
        }
    }
}

app.http("leagueCreate", { methods: ["POST"], route: "league/{action}", authLevel: "anonymous", handler: leagueAction });
app.http("leagueAction", { methods: ["POST"], route: "league/{league_id}/{action}", authLevel: "anonymous", handler: leagueAction });
