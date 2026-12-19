import { get, locked, relations } from "./teamActions";
import { doUpsertRelation } from "./doUpsertRelation";
import { rankedTeamMembers, saveTeamRankOrder } from "./teamRelations";

export async function groupTeams(groupId: string) {
    const links = (await relations(groupId)).filter(row => row.rowKey.startsWith("team_"));
    const teams = await Promise.all(links.map(row => get("team", row.rowKey)));
    return teams.filter((row): row is NonNullable<typeof row> => !!row)
        .sort((a, b) => b.rowKey.localeCompare(a.rowKey));
}

export async function addCurrentTeamMember(groupId: string, userId: string, isAdmin: boolean) {
    const team = (await groupTeams(groupId)).find(row => row.state === "active" || row.state === "importing");
    if (!team) return;
    await locked(team.rowKey, async () => {
        const existing = await get(team.rowKey, userId);
        await doUpsertRelation(team.rowKey, userId, {
            is_admin: isAdmin, is_member: true,
            ...(existing?.state !== "left" && Number(existing?.rank) > 0 ? { rank: existing?.rank } : {})
        });
        for (const link of (await relations(team.rowKey)).filter(row => row.rowKey.startsWith("round_"))) {
            const round = await get("round", link.rowKey);
            if (!round || round.state === "complete" || round.state === "eliminated") continue;
            const role = await get(link.rowKey, userId);
            if (!role || existing?.state === "left")
                await doUpsertRelation(link.rowKey, userId, { role: "pending" });
        }
    });
}

export async function removeCurrentTeamMember(groupId: string, userId: string) {
    const team = (await groupTeams(groupId)).find(row => row.state === "active" || row.state === "importing");
    if (!team) return;
    await locked(team.rowKey, async () => {
        const links = await relations(team.rowKey);
        if (links.some(row => row.rowKey === userId))
            await doUpsertRelation(team.rowKey, userId, { state: "left", is_member: false, is_admin: false });
        await saveTeamRankOrder(team.rowKey, rankedTeamMembers(links).filter(row => row.rowKey !== userId));
        for (const link of links.filter(row => row.rowKey.startsWith("round_"))) {
            if ((await get("round", link.rowKey))?.state === "complete") continue;
            if (await get(link.rowKey, userId))
                await doUpsertRelation(link.rowKey, userId, { role: "unavailable" });
        }
    });
}
