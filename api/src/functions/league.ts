import { createLeague, activateLeague, updateLeague, updateBracket, joinLeague, recordLeagueResult } from "../services/publish";
import { advanceLeagueRound } from "../services/schedule";
import { clearRecovery, migrateRecovery, readRecovery, saveRecovery } from "../helpers/recovery";
import { acquireGuard } from "../helpers/operationGuard";
import { purgeBooking } from "../helpers/courtBookingStore";
import { isSystemAdmin } from "../helpers/requestScope";
import { logScheduled } from "../helpers/logResponse";
import { recordTarget } from "../helpers/requestScope";
import { errorDetails } from "../helpers/diagnostics";
import { isAdmin, isParticipant, isArchived, archivedResponse } from "../helpers/permissions";
import { odata } from "@azure/data-tables";
import { app, type HttpRequest, type InvocationContext } from "@azure/functions";
import { client, entityEdits, get, relations, reply, signedEntityRequest } from "../helpers/clubEntityRequests";
import { doAssetToPublic } from "../helpers/doAssetToPublic";
import { requestClub } from "../helpers/requestClub";
import { findOwningClub } from "../helpers/findOwningClub";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { doSendPush } from "../helpers/doSendPush";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { assignedBrackets, drawAssignedBrackets, entrantBracket, leagueIdFor, leagueRounds, type LeaguePlayer } from "../helpers/leagueSchedule";
import { currentLeagueSeason, roundDue, seasonRounds } from "../helpers/advanceLeagueSchedule";
import { applyLeagueReplacement, planLeagueReplacement, type LeagueReplacement } from "../helpers/leagueReplacement";
import { isMatchFormat, isSingleSetResult, matchFormatRules, setsWon } from "../helpers/matchFormats";

type Row = NonNullable<Awaited<ReturnType<typeof get>>>;

const typeOf = (id: string) => id.split("_", 1)[0];

async function saveMatchResult(match: NonNullable<Awaited<ReturnType<typeof get>>>, winner: number,
    played: boolean, scores: (number | string)[]) {
    await saveRecovery("league_result", match.rowKey, { pending_league_result: JSON.stringify({ winner, played, scores }) });
    for (const side of await relations(match.rowKey)) {
        if (!["competitor", "participant", "pair"].includes(String(side.role))) continue;
        const index = Number(side.slot) - 1;
        const result = winner < 0 ? "unplayed" : index === winner ? "winner" : played ? "loser" : "forfeiter";
        await doUpsertRelation(match.rowKey, side.rowKey, {
            role: side.role, slot: side.slot, result,
            ...(played && side.role !== "pair" ? { score: scores[index] } : {})
        });
    }
    await client.updateEntity({
        partitionKey: "match", rowKey: match.rowKey, state: "complete",
        played, is_walkover: !played && winner >= 0
    }, "Merge", { etag: match.etag });
    await clearRecovery("league_result", match.rowKey);
    await purgeBooking(match.rowKey, match.court_booking_reference);
}

async function recoverResult(match: Row) {
    await migrateRecovery(client, match);
    const saved = await readRecovery("league_result", match.rowKey);
    if (!saved) return false;
    const pending = JSON.parse(saved.pending_league_result);
    await saveMatchResult(match, pending.winner, pending.played, pending.scores);
    return true;
}

async function drawSeason(leagueId: string, seasonId: string, roster: LeaguePlayer[], format: string, renew: () => Promise<void>) {
    const divisions = drawAssignedBrackets(roster, seasonId);
    const names = new Map(await Promise.all(roster.map(async ({ id }) => [id, String((await get("user", id))?.name ?? "Player")] as const)));
    const schedule = divisions.map(({ division, pairs: entries }) => {
        const pairs = entries.map((users, position) => {
            const id = leagueIdFor("pair", seasonId, `${division - 1}:${position}`);
            return { id, users, name: users.map(user => names.get(user.id)?.split(" ")[0]).join(" and ") };
        });
        return { division, pairs, rounds: leagueRounds(pairs) };
    });
    const roundIds = Array.from({ length: Math.max(...schedule.map(division => division.rounds.length)) },
        (_, index) => leagueIdFor("round", seasonId, String(index + 1)));
    for (const [index, roundId] of roundIds.entries()) {
        await renew();
        await doUpsertEntity("round", roundId, { name: `Round ${index + 1}`, state: "pending" });
        await doUpsertRelation(seasonId, roundId, { number: index + 1 });
    }
    for (const { division, pairs, rounds } of schedule) {
        for (const pair of pairs) {
            await doUpsertEntity("pair", pair.id, { name: pair.name });
            await doUpsertRelation(seasonId, pair.id, { division, points: 0, played: 0 });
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
                    await doUpsertRelation(roundIds[round], id);
                    await doUpsertRelation(leagueId, id);
                    for (const [slot, side] of match.sides.entries()) {
                        await doUpsertRelation(id, side, { role: "competitor", slot: slot + 1 });
                        if (match.points === 2) {
                            for (const member of (slot === 0 ? first : second).users)
                                await doUpsertRelation(id, member.id, { role: "participant", slot: slot + 1 });
                        } else {
                            await doUpsertRelation(id, (slot === 0 ? first : second).id, { role: "pair", slot: slot + 1 });
                        }
                    }
                    await doUpsertEntity("match", id, {
                        name: match.labels.join(" vs "), state: "pending", match_format: format,
                        division, league_points: match.points
                    });
                }));
                for (const result of results) if (result.status === "rejected") throw result.reason;
            }
        }
    }
}

async function withLeagueGuard<T>(league: Row, context: InvocationContext,
    action: (renew: () => Promise<void>) => Promise<T>): Promise<T | undefined> {
    const id = league.rowKey;
    const guard = await acquireGuard(id, 120_000, league, () => get("league", id));
    if (!guard) return undefined;
    try {
        await migrateRecovery(client, league);
        return await action(guard.renew);
    } finally {
        await guard.release();
    }
}

export async function forfeitLeagueMatches(id: string, caller: string, context: InvocationContext) {
    const league = await get("league", id);
    if (!league || league.state !== "active") return true;
    return withLeagueGuard(league, context, async renew => {
        for (const side of await relations(caller)) {
            if (!side.rowKey.startsWith("match_") || ![1, 2].includes(Number(side.slot))) continue;
            if (!await get(id, side.rowKey)) continue;
            await renew();
            const match = await get("match", side.rowKey);
            if (!match || !["active", "pending"].includes(String(match.state))) continue;
            if (!await recoverResult(match)) await saveMatchResult(match, 2 - Number(side.slot), false, []);
        }
        return true;
    });
}

async function publicationPending(season: Row) {
    await migrateRecovery(client, season);
    if (await readRecovery("round_publish", season.rowKey)) return true;
    for (const round of await seasonRounds(season.rowKey)) {
        await migrateRecovery(client, round);
        if (round.state !== "pending" && await readRecovery("round_notifications", round.rowKey)) return true;
    }
    return false;
}

async function publishLeagueRounds(season: Row, context: InvocationContext, renew: () => Promise<void>, clubId: string) {
    await doGuidsToPrivate(clubId);
    await migrateRecovery(client, season);
    await clearRecovery("round_publish", season.rowKey);
    for (const round of await seasonRounds(season.rowKey)) {
        await migrateRecovery(client, round);
        if (round.state === "pending") continue;
        const notice = await readRecovery("round_notifications", round.rowKey);
        if (!notice) continue;
        // Claim once under the league guard after the snapshot is published.
        await clearRecovery("round_notifications", round.rowKey, notice.etag);
        for (const link of await relations(round.rowKey)) {
            if (!link.rowKey.startsWith("match_")) continue;
            await renew();
            const match = await get("match", link.rowKey);
            if (match?.state !== "active") continue;
            const users = (await relations(match.rowKey)).filter(row => row.rowKey.startsWith("user_") &&
                (row.role === "competitor" || row.role === "participant"));
            await doSendPush({
                userIds: users.map(row => row.rowKey), heading: String(match.name),
                content: "You're up. Your next league match is ready to play.",
                path: `match/${match.rowKey}`, collapseId: match.rowKey, clubId
            }, context);
        }
    }
}

async function publishReplacement(leagueId: string, replacement: LeagueReplacement, clubId: string,
    context: InvocationContext, renew: () => Promise<void>) {
    await applyLeagueReplacement(leagueId, replacement, renew);
    await doGuidsToPrivate(clubId);
    await renew();
    await clearRecovery("league_replacement", leagueId);
    for (const fixture of replacement.fixtures.filter(match => match.active)) {
        await renew();
        await doSendPush({
            userIds: [replacement.incoming], heading: fixture.name,
            content: "You've joined this league match as a replacement.",
            path: `match/${fixture.id}`, collapseId: fixture.id, clubId
        }, context);
    }
}

export async function recoverLeague(id: string, matches: string[], context: InvocationContext) {
    const league = await get("league", id);
    if (league?.state !== "active") return;
    const clubId = await findOwningClub(client, id);
    if (!clubId) return;
    await withLeagueGuard(league, context, async renew => {
        const season = await currentLeagueSeason(id);
        if (season?.state === "drawing") {
            const result = await startSeason(id, league, season, renew, context, clubId);
            if (result.status !== 200) throw Error("Incomplete league draw inputs");
        }
        for (const matchId of matches) {
            await renew();
            const match = await get("match", matchId);
            if (match && await get(id, matchId) && await recoverResult(match)) await doGuidsToPrivate(clubId);
        }
    });
}

export async function advanceDueLeagueRounds(context: InvocationContext) {
    for await (const season of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq 'season' and state eq 'active'` }
    })) {
        const leagueLink = (await relations(season.rowKey)).find(row => row.rowKey.startsWith("league_"));
        const league = leagueLink && await get("league", leagueLink.rowKey);
        if (!league) continue;
        const clubId = await findOwningClub(client, league.rowKey);
        if (!clubId) continue;
        try {
            await withLeagueGuard(league, context, async renew => {
                const saved = await readRecovery("league_replacement", league.rowKey);
                if (saved) {
                    await publishReplacement(league.rowKey, JSON.parse(saved.pending_replacement), clubId, context, renew);
                    await logScheduled(context, {
                        action: "league/replace", target: league.rowKey, subject: league.rowKey,
                        success: true, message: "Pending league replacement completed"
                    });
                }
                const current = await currentLeagueSeason(league.rowKey);
                if (current?.rowKey !== season.rowKey || current.state !== "active") return;
                const changed = await advanceLeagueRound(context, league.rowKey, current, renew, recoverResult);
                if (changed || await publicationPending(current))
                    await publishLeagueRounds(current, context, renew, clubId);
                if (changed) await logScheduled(context, {
                    action: "league/advance", target: current.rowKey, subject: league.rowKey,
                    success: true, message: "League schedule advanced"
                });
            });
        } catch (error) {
            await logScheduled(context, {
                action: "league/advance", target: season.rowKey, subject: league.rowKey,
                success: false, message: "League schedule update failed"
            });
            context.warn(`Could not progress league ${league.rowKey}`, errorDetails(error));
        }
    }
}

async function startSeason(id: string, league: Row, season: Row | undefined, renew: () => Promise<void>, context: InvocationContext, clubId: string) {
    const number = season?.state === "drawing" ? Number(season.number) : Number(season?.number ?? 0) + 1;
    const seasonId = season?.state === "drawing" ? season.rowKey : leagueIdFor("season", id, String(number));
    const roster: LeaguePlayer[] = (await relations(id))
        .filter(row => row.rowKey.startsWith("user_") && row.is_participant === true)
        .map(row => ({ id: row.rowKey, division: entrantBracket(row.division) }));
    if (!roster.length || assignedBrackets(roster).some(([, players]) => players.length !== 6 && players.length !== 8))
        return reply(400, "Each bracket with players needs six or eight accepted entrants");
    if (season?.state !== "drawing") {
        await doUpsertEntity("season", seasonId, { name: `Season ${number}`, number, state: "drawing" });
    }
    await doUpsertRelation(id, seasonId, { number });
    for (const player of roster) {
        await renew();
        await doUpsertRelation(seasonId, player.id, { role: "entrant", division: player.division });
    }
    // Derive previous partners from the preceding season on every draw attempt.
    const previousLink = (await relations(id)).filter(row => row.rowKey.startsWith("season_") && row.rowKey !== seasonId)
        .sort((a, b) => Number(b.number) - Number(a.number))[0];
    if (previousLink) {
        const byId = new Map(roster.map(player => [player.id, player]));
        for (const pair of (await relations(previousLink.rowKey)).filter(row => row.rowKey.startsWith("pair_"))) {
            const members = (await relations(pair.rowKey)).filter(row => row.role === "member");
            for (const [index, member] of members.entries()) {
                const player = byId.get(member.rowKey);
                if (player) player.previous = members[1 - index]?.rowKey;
            }
        }
    }
    await drawSeason(id, seasonId, roster, String(league.match_format), renew);
    await client.updateEntity({ partitionKey: "season", rowKey: seasonId, state: "active", start_at: Date.now() }, "Merge");
    const started = await get("season", seasonId);
    if (!started) throw new Error("League season was not saved");
    await advanceLeagueRound(context, id, started, renew, recoverResult);
    await publishLeagueRounds(started, context, renew, clubId);
    return reply(200, "Season started", id);
}

export async function leagueAction(request: HttpRequest, context: InvocationContext) {
    const signed = await signedEntityRequest(request, context, "league");
    if ("status" in signed) return signed;
    const { data, caller, caller_id, notify } = signed;
    const action = request.params.action;
    const club = await requestClub(request, client, request.params.league_id, data.club_id);
    if (!club) return reply(400, "Open the club website to manage a league");
    if (action === "create" && !request.params.league_id) {
        const name = typeof data.name === "string" ? data.name.trim() : "";
        if (!name || name.length > 80 || !isMatchFormat(data.match_format))
            return reply(400, "Enter a league name and choose a match format");
        const id = doNewGuid("league");
        await doUpsertRelation(club.clubId, id);
        await doUpsertRelation(id, caller_id, { is_admin: true });
        await doUpsertEntity("league", id, { name, state: "pending", match_format: data.match_format });
        await createLeague(context, id, club.clubId);
        const admins = (await relations(club.clubId)).filter(row => row.is_admin === true).map(row => row.rowKey);
        await notify(admins, name, "A league is awaiting club approval", id);
        return reply(200, "League creation request submitted", id);
    }
    const id = request.params.league_id;
    const league = id && await get("league", id, true);
    if (!id || !league || !await get(club.clubId, id)) return reply(404, "League not found");
    if (isArchived(league)) return archivedResponse("league");
    if (action === "activate") {
        if (!isSystemAdmin() && !isAdmin(await get(club.clubId, caller_id)))
            return reply(403, "Only a club admin can approve this league");
        await client.updateEntity({ partitionKey: "league", rowKey: id, state: "active" }, "Merge");
        await activateLeague(context, id, club.clubId);
        return reply(200, "League approved", id);
    }
    if (league.state !== "active" && action !== "update") return reply(409, "This league is awaiting club approval");
    const membership = await get(id, caller_id);
    const admin = isSystemAdmin() || isAdmin(membership);
    if (!admin && !["join", "leave", "score"].includes(action))
        return reply(403, "Only a league administrator can perform this action");

    const result = await withLeagueGuard(league, context, async renew => {
        const saved = await readRecovery("league_replacement", id);
        if (saved) {
            const pending: LeagueReplacement = JSON.parse(saved.pending_replacement);
            await publishReplacement(id, pending, club.clubId, context, renew);
            if (action === "replace" && data.user_id === pending.outgoing && data.replacement_id === pending.incoming)
                return reply(200, "League participant replaced", id);
        }
        if (action === "update") {
            const edits = entityEdits(data, false);
            if ("status" in edits) return edits;
            const { name, image } = edits;
            if (name && name.length > 80) return reply(400, "League name must be 80 characters or fewer");
            if (image) await doAssetToPublic(image, `${id}.jpg`);
            await renew();
            await client.updateEntity({
                partitionKey: "league", rowKey: id,
                ...(name !== undefined ? { name } : {}),
                ...(image ? { image_updated_at: Math.max(Date.now(), Number(league.image_updated_at ?? 0) + 1) } : {})
            }, "Merge");
            await updateLeague(context, id, club.clubId);
            return reply(200, "League updated", id);
        }
        const season = await currentLeagueSeason(id);
        if (action === "replace") {
            if (season?.state !== "active" || season.scoring_closed === true || data.season_id !== season.rowKey)
                return reply(409, "An active season is required");
            const outgoing = data.user_id;
            const incoming = data.replacement_id;
            if (typeof outgoing !== "string" || typeof incoming !== "string" ||
                !outgoing.startsWith("user_") || !incoming.startsWith("user_") || outgoing === incoming)
                return reply(400, "Choose a participant and a pending replacement");
            const applicant = await get(id, incoming);
            if (applicant?.state !== "pending" || applicant.is_participant === true || !await get("user", incoming))
                return reply(409, "This player no longer has a pending request");
            const replacement = await planLeagueReplacement(season.rowKey, outgoing, incoming, renew, recoverResult);
            if (!replacement) return reply(409, "This player is no longer in the season lineup");
            await saveRecovery("league_replacement", id, { pending_replacement: JSON.stringify(replacement) });
            await publishReplacement(id, replacement, club.clubId, context, renew);
            return reply(200, "League participant replaced", id);
        }
        if (["join", "leave", "accept", "reject", "revert", "bracket"].includes(action)) {
            if (season?.state === "drawing") return reply(409, "The season draw is in progress");
            const review = action === "accept" || action === "reject" || action === "revert" || action === "bracket";
            if (season?.state === "active") {
                if (review && action !== "reject")
                    return reply(409, "League entrants can be managed between seasons");
                if (action === "leave" && (await get(season.rowKey, caller_id))?.role === "entrant")
                    return reply(409, "Players can leave after the season or once replaced");
            }
            const entrant = review ? data.user_id : caller_id;
            if (typeof entrant !== "string" || !entrant.startsWith("user_"))
                return reply(400, "Choose a league entrant");
            const existing = await get(id, entrant);
            if (action === "bracket") {
                if (!isParticipant(existing))
                    return reply(409, "Brackets can be edited for accepted players between seasons");
                const from = data.from;
                const to = data.to;
                if (typeof from !== "number" || typeof to !== "number" ||
                    !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < 1 || Math.abs(to - from) !== 1)
                    return reply(400, "Choose an adjacent bracket");
                const current = entrantBracket(existing.division);
                if (current !== from && current !== to) return reply(409, "The entrant’s bracket changed. Refresh and try again");
                await doUpsertRelation(id, entrant, {
                    is_admin: existing.is_admin === true, state: "accepted", is_participant: true,
                    division: to
                });
                await updateBracket(context, id, club.clubId);
                return reply(200, "League bracket updated", id);
            }
            const state = action === "join" || action === "revert" ? "pending" : action === "accept" ? "accepted" : "left";
            if (action === "revert" && existing?.is_participant !== true && existing?.state !== "pending")
                return reply(409, "This entrant has not been accepted");
            if ((action === "accept" || action === "reject") && existing?.state !== "pending" && existing?.state !== state)
                return reply(409, "This entrant has no pending join request");
            if (action !== "join" || existing?.is_participant !== true) {
                let division = Number(existing?.division ?? 0);
                if (action === "accept" && existing?.is_participant !== true) {
                    const counts = new Map<number, number>();
                    for (const row of await relations(id)) {
                        if (!row.rowKey.startsWith("user_") || row.is_participant !== true) continue;
                        const bracket = entrantBracket(row.division);
                        counts.set(bracket, (counts.get(bracket) ?? 0) + 1);
                    }
                    division = 1;
                    while ((counts.get(division) ?? 0) >= 8) division++;
                }
                await doUpsertRelation(id, entrant, {
                    ...(existing?.is_admin === true ? { is_admin: true } : {}),
                    state, is_participant: state === "accepted",
                    ...(state === "accepted" && existing?.is_participant === true && existing.bracket_movement
                        ? { bracket_movement: existing.bracket_movement } : {}),
                    division
                });
                if (action === "join" && existing?.state !== "pending") {
                    await joinLeague(context, id, club.clubId);
                    const admins = (await relations(id))
                        .filter(row => row.is_admin === true && row.rowKey.startsWith("user_"))
                        .map(row => row.rowKey);
                    if (admins.length)
                        await notify(admins, String(league.name), `${caller.name || "A player"} has requested to join`, id);
                    return reply(200, "Join request submitted", id);
                }
            }
        } else if (action === "start") {
            if (season?.state === "active") {
                await publishLeagueRounds(season, context, renew, club.clubId);
                return reply(200, "Season already started", id);
            }
            return startSeason(id, league, season, renew, context, club.clubId);
        } else if (action === "advance") {
            if (season?.state !== "active" || typeof data.round_id !== "string")
                return reply(409, "Choose the active round");
            recordTarget(data.round_id);
            if (!await advanceLeagueRound(context, id, season, renew, recoverResult, data.round_id))
                return reply(409, "The active round has changed. Refresh and try again");
            await publishLeagueRounds(season, context, renew, club.clubId);
            return reply(200, "League round closed", id);
        } else if (action === "score") {
            if (season?.state !== "active" || typeof data.match_id !== "string")
                return reply(409, "No active season for this match");
            recordTarget(data.match_id);
            const match = await get("match", data.match_id);
            if (!match || !await get(id, match.rowKey))
                return reply(404, "League match not found");

            const sideLinks = await relations(match.rowKey);
            const roundLink = sideLinks.find(row => row.rowKey.startsWith("round_"));
            const round = roundLink && await get("round", roundLink.rowKey);
            if (!round || !await get(season.rowKey, round.rowKey)) return reply(404, "League match not found");
            const isPlayer = sideLinks.some(row => row.rowKey === caller_id &&
                (row.role === "competitor" || row.role === "participant"));
            if (!admin && !isPlayer) return reply(403, "Only a participant can submit a result");
            if (await recoverResult(match)) {
                await recordLeagueResult(context, match.rowKey, club.clubId);
                return reply(200, "Pending league result recorded", match.rowKey);
            }
            const oldResult = match.state === "complete";
            if (match.state === "incomplete" || (!oldResult && (round.state === "closing" || round.state === "complete" || roundDue(round))))
                return reply(409, "This match is incomplete. Its scoring window has closed");
            if (!oldResult && (match.state !== "active" || round.state !== "active"))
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
            await recordLeagueResult(context, match.rowKey, club.clubId);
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
                    context.warn("League result notification failed", errorDetails(error));
                }
            }
            return reply(200, oldResult ? (admin ? "League result updated" : "League result already recorded") : "League result recorded", match.rowKey);
        } else if (action === "end") {
            if (season?.state === "complete") {
                await doGuidsToPrivate(club.clubId);
                return reply(200, "Season already ended", id);
            }
            if (season?.state !== "active" || season.scoring_closed !== true)
                return reply(409, "Wait until the final round closes");
            const totals = new Map<string, { points: number; played: number }>();
            for (const round of await seasonRounds(season.rowKey)) {
                for (const link of await relations(round.rowKey)) {
                    if (!link.rowKey.startsWith("match_")) continue;
                    await renew();
                    const match = await get("match", link.rowKey);
                    if (match?.state === "incomplete") continue;
                    if (match?.state !== "complete") return reply(409, "Resolve all outstanding matches first");
                    for (const side of (await relations(match.rowKey)).filter(row => row.rowKey.startsWith("pair_"))) {
                        const total = totals.get(side.rowKey) ?? { points: 0, played: 0 };
                        if (side.result === "winner") total.points += Number(match.league_points);
                        if (match.played === true) total.played++;
                        totals.set(side.rowKey, total);
                    }
                }
            }
            const pairs = (await relations(season.rowKey)).filter(row => typeOf(row.rowKey) === "pair").map(row => ({
                id: row.rowKey, division: Number(row.division),
                ...(totals.get(row.rowKey) ?? { points: 0, played: 0 })
            }));
            const divisions = [...new Set(pairs.map(pair => pair.division))].sort((a, b) => a - b);
            for (const [index, division] of divisions.entries()) {
                const table = pairs.filter(pair => pair.division === division)
                    .sort((a, b) => b.points - a.points || b.played - a.played || a.id.localeCompare(b.id));
                for (const [position, pair] of table.entries()) {
                    await renew();
                    await doUpsertRelation(season.rowKey, pair.id, { division, rank: position + 1, points: pair.points, played: pair.played });
                    const members = (await relations(pair.id)).filter(row => row.role === "member");
                    const next = position === 0 && index > 0 ? divisions[index - 1]
                        : position === table.length - 1 && index < divisions.length - 1 ? divisions[index + 1] : division;
                    for (const member of members) {
                        const entry = await get(id, member.rowKey);
                        await doUpsertRelation(id, member.rowKey, {
                            is_admin: entry?.is_admin === true, is_participant: entry?.is_participant === true,
                            ...(entry?.state ? { state: entry.state } : {}),
                            division: next,
                            ...(next !== division ? { bracket_movement: next < division ? "promoted" : "relegated" } : {})
                        });
                    }
                }
            }
            await client.updateEntity({ partitionKey: "season", rowKey: season.rowKey, state: "complete" }, "Merge");
        } else return reply(404, "This league action is unavailable");

        await updateLeague(context, id, club.clubId);
        const outcome: Record<string, string> = {
            join: membership?.is_participant === true ? "Already entered in this league" : "League join request already pending",
            leave: "Left the league",
            accept: "League entry accepted",
            reject: "League join request rejected",
            revert: "League entry returned to pending status",
            end: "League season ended"
        };
        return reply(200, outcome[action] ?? "League updated", id);
    });
    return result ?? reply(409, "Another league update is in progress. Try again shortly");
}

app.http("leagueCreate", { methods: ["POST"], route: "league/{action}", authLevel: "anonymous", handler: leagueAction });
app.http("leagueAction", { methods: ["POST"], route: "league/{league_id}/{action}", authLevel: "anonymous", handler: leagueAction });
