import { rankTeamMember } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, withTeam, get, reply } from "../helpers/teamActions";
import { isTeamAdmin, isTeamMember, rankedTeamMembers, saveTeamRank, saveTeamRankOrder } from "../helpers/teamRelations";

export async function teamRank(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, team, mine, data, graph }) => {
        if (!isSystemAdmin() && (!isTeamAdmin(mine) || mine?.state === "left"))
            return reply(403, "Only a team administrator can rank players");
        if (team.state !== "active") return reply(409, "The team must be active");
        const userId = data.user_id;
        if (typeof userId !== "string" || !userId.startsWith("user_"))
            return reply(400, "Select a player");
        const swap = data.swap;
        if (swap === undefined && typeof data.ranked !== "boolean")
            return reply(400, "Choose a rank change or select adjacent ranks to swap");

        const member = graph.relations.find((row) => row.rowKey === userId);
        if (!member || ["left", "pending", "rejecting"].includes(member.state) ||
            !isTeamMember(member) || !(await get("user", userId)))
            return reply(409, "Only current team members can be ranked");

        const ranked = rankedTeamMembers(graph.relations);
        if (swap !== undefined) {
            if (!swap || typeof swap !== "object" || Array.isArray(swap))
                return reply(400, "Only adjacent ranks can be swapped");
            const { user_id, from, to } = swap as Record<string, unknown>;
            if (typeof user_id !== "string" || typeof from !== "number" || typeof to !== "number" ||
                !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < 1 || from === to)
                return reply(400, "Select the adjacent player and both ranks");
            const index = ranked.findIndex(row => row.rowKey === userId);
            const adjacentIndex = ranked.findIndex(row => row.rowKey === user_id);
            if (index < 0 || adjacentIndex < 0 || Math.abs(index - adjacentIndex) !== 1)
                return reply(409, "The players must occupy adjacent ranks");
            const adjacent = ranked[adjacentIndex];
            const alreadySwapped = Number(member.rank) === to && Number(adjacent.rank) === from;
            if (!alreadySwapped && (Number(member.rank) !== from || Number(adjacent.rank) !== to))
                return reply(409, "The ranks have changed. Refresh and try again");
            if (!alreadySwapped) {
                await client.submitTransaction([
                    ["update", { partitionKey: teamId, rowKey: userId, rank: to }, "Merge", { etag: member.etag }],
                    ["update", { partitionKey: teamId, rowKey: adjacent.rowKey, rank: from }, "Merge", { etag: adjacent.etag }]
                ]);
            }
            await saveTeamRank(teamId, member, to);
            await saveTeamRank(teamId, adjacent, from);
            await rankTeamMember(context, teamId);
            return reply(200, "Ranks swapped", undefined, teamId);
        }
        if (!data.ranked) {
            await saveTeamRank(teamId, member, 0);
            await saveTeamRankOrder(teamId, ranked.filter((row) => row.rowKey !== userId));
        } else {
            if (!ranked.some((row) => row.rowKey === userId)) ranked.push(member);
            await saveTeamRankOrder(teamId, ranked);
        }
        await rankTeamMember(context, teamId);
        return reply(200, data.ranked ? "Rank assigned" : "Rank removed", undefined, teamId);
    });
}

app.http("teamRank", {
    methods: ["POST"],
    route: "team/{team_id}/rank",
    authLevel: "anonymous",
    handler: teamRank,
});
