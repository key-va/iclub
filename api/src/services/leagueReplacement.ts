import { client, get, relations } from "./clubEntityRequests";
import { doUpsertRelation } from "./doUpsertRelation";
import { seasonRounds } from "./advanceLeagueSchedule";

type LeagueMatchChange = {
    id: string;
    name: string;
    role: "competitor" | "participant";
    slot: number;
    active: boolean;
};

export type LeagueReplacement = {
    outgoing: string;
    incoming: string;
    season: string;
    pair: string;
    division: number;
    name: string;
    fixtures: LeagueMatchChange[];
};

async function playerName(id: string) {
    return String((await get("user", id))?.name ?? "Player");
}

export async function planLeagueReplacement(season: string, outgoing: string, incoming: string,
    renew: () => Promise<void>, recoverResult: (match: NonNullable<Awaited<ReturnType<typeof get>>>) => Promise<void>) {
    const entrant = await get(season, outgoing);
    if (entrant?.role !== "entrant" || (await get(season, incoming))?.role === "entrant")
        return;
    const memberships = (await relations(outgoing)).filter(row => row.rowKey.startsWith("pair_") && row.role === "member");
    for (const membership of memberships) {
        const pair = membership.rowKey;
        if (!await get(season, pair)) continue;
        const members = (await relations(pair)).filter(row => row.role === "member");
        const partner = members.find(row => row.rowKey !== outgoing);
        if (members.length !== 2 || !partner) return;
        const oldPairName = String((await get("pair", pair))?.name ?? "");
        const oldFirst = (await playerName(outgoing)).split(" ")[0];
        const partnerFirst = (await playerName(partner.rowKey)).split(" ")[0];
        const incomingName = await playerName(incoming);
        const newFirst = incomingName.split(" ")[0];
        const name = oldPairName === `${partnerFirst} and ${oldFirst}`
            ? `${partnerFirst} and ${newFirst}` : `${newFirst} and ${partnerFirst}`;
        const fixtures: LeagueMatchChange[] = [];
        for (const round of await seasonRounds(season)) {
            if (round.state !== "active" && round.state !== "pending") continue;
            for (const link of (await relations(round.rowKey)).filter(row => row.rowKey.startsWith("match_"))) {
                await renew();
                const oldSide = await get(link.rowKey, outgoing);
                if (oldSide?.role !== "competitor" && oldSide?.role !== "participant") continue;
                const match = await get("match", link.rowKey);
                if (!match || (match.state !== "active" && match.state !== "pending")) continue;
                if (match.pending_league_result) {
                    await recoverResult(match);
                    continue;
                }
                const slot = Number(oldSide.slot);
                const other = (await relations(match.rowKey)).find(row => row.role === "competitor" && row.slot !== slot);
                if (!other || (slot !== 1 && slot !== 2)) throw new Error("League fixture is missing a side");
                const otherName = oldSide.role === "competitor" ? await playerName(other.rowKey)
                    : String((await get("pair", other.rowKey))?.name ?? "Pair");
                const sideName = oldSide.role === "competitor" ? incomingName : name;
                fixtures.push({ id: match.rowKey, name: slot === 1 ? `${sideName} vs ${otherName}` : `${otherName} vs ${sideName}`,
                    role: oldSide.role, slot, active: match.state === "active" });
            }
        }
        return { outgoing, incoming, season, pair, division: Number(entrant.division), name, fixtures };
    }
}

async function removeLink(a: string, b: string) {
    for (const [pk, rk] of [[a, b], [b, a]]) {
        try {
            await client.deleteEntity(pk, rk);
        } catch (error: any) {
            if (error?.statusCode !== 404) throw error;
        }
    }
}

export async function applyLeagueReplacement(league: string, replacement: LeagueReplacement, renew: () => Promise<void>) {
    const { outgoing, incoming, season, pair, division, name, fixtures } = replacement;
    for (const fixture of fixtures) {
        await renew();
        await doUpsertRelation(fixture.id, incoming, { role: fixture.role, slot: fixture.slot });
        await removeLink(fixture.id, outgoing);
        await client.updateEntity({ partitionKey: "match", rowKey: fixture.id, name: fixture.name }, "Merge");
    }
    await doUpsertRelation(pair, incoming, { role: "member" });
    await removeLink(pair, outgoing);
    await client.updateEntity({ partitionKey: "pair", rowKey: pair, name }, "Merge");
    await doUpsertRelation(season, incoming, { role: "entrant", division });
    await doUpsertRelation(season, outgoing, { role: "replaced", division });
    for (const [id, accepted] of [[incoming, true], [outgoing, false]] as const) {
        const membership = await get(league, id);
        await doUpsertRelation(league, id, {
            ...(membership?.is_admin === true ? { is_admin: true } : {}),
            state: accepted ? "accepted" : "pending", is_participant: accepted, division
        });
    }
}
