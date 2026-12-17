import { saveRecovery } from "./recovery";
import { client, get, relations } from "./clubEntityRequests";
import { leagueBoundaryReached } from "./leagueSchedule";

type Row = NonNullable<Awaited<ReturnType<typeof get>>>;

export async function currentLeagueSeason(leagueId: string) {
    const latest = (await relations(leagueId)).filter(row => row.rowKey.startsWith("season_"))
        .sort((a, b) => Number(b.number) - Number(a.number))[0];
    return latest && get("season", latest.rowKey);
}

export async function seasonRounds(seasonId: string) {
    const links = (await relations(seasonId)).filter(row => row.rowKey.startsWith("round_"))
        .sort((a, b) => Number(a.number) - Number(b.number));
    return (await Promise.all(links.map(row => get("round", row.rowKey))))
        .filter((row): row is Row => !!row);
}

export function roundDue(round: Row, now = Date.now()) {
    return typeof round.opened_at === "number" && leagueBoundaryReached(round.opened_at, 1, now);
}

async function roundMatches(roundId: string) {
    const links = (await relations(roundId)).filter(row => row.rowKey.startsWith("match_"));
    const matches = await Promise.all(links.map(row => get("match", row.rowKey)));
    if (matches.some(match => !match)) throw new Error("League round is missing a match");
    return matches as Row[];
}

// Caller holds the same league guard used by scoring and season actions.
export async function progressLeagueRound(season: Row, renew: () => Promise<void>,
    recoverResult: (match: Row) => Promise<boolean>, expectedRound?: string) {
    const rounds = await seasonRounds(season.rowKey);
    if (!rounds.length) return false;
    const current = rounds.find(round => round.state === "active" || round.state === "closing");
    if (expectedRound && current?.rowKey !== expectedRound) return false;
    // Only an explicit admin action can start closing an active round. With no
    // expected round, resume a closure or finish opening a round after interruption.
    if (season.scoring_closed === true || (current?.state === "active" && !expectedRound))
        return false;

    if (current) {
        await client.updateEntity({ partitionKey: "round", rowKey: current.rowKey, state: "closing" }, "Merge");
        for (const match of await roundMatches(current.rowKey)) {
            await renew();
            if (!await recoverResult(match) && match.state === "active") {
                await client.updateEntity({ partitionKey: "match", rowKey: match.rowKey, state: "incomplete" },
                    "Merge", { etag: match.etag });
            }
        }
        await client.updateEntity({ partitionKey: "round", rowKey: current.rowKey, state: "complete" }, "Merge");
    }
    const next = rounds.find(round => round.state === "pending");
    if (!next) {
        await saveRecovery("round_publish", season.rowKey, { round_publish_pending: true });
        await client.updateEntity({ partitionKey: "season", rowKey: season.rowKey, scoring_closed: true }, "Merge");
        return true;
    }

    for (const match of await roundMatches(next.rowKey)) {
        await renew();
        if (match.state === "pending") {
            await client.updateEntity({ partitionKey: "match", rowKey: match.rowKey, state: "active" },
                "Merge", { etag: match.etag });
        }
    }
    await saveRecovery("round_notifications", next.rowKey, { release_notifications_pending: true });
    await client.updateEntity({ partitionKey: "round", rowKey: next.rowKey,
        state: "active", opened_at: Date.now() }, "Merge");
    return true;
}
