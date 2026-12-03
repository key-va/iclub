import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withTeam, get, reply } from "../services/teamActions";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { isTeamAdmin, isTeamMember, rankedTeamMembers, saveTeamRank, saveTeamRankOrder } from "../services/teamRelations";

export async function teamRank(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, team, mine, data, graph }) => {
        if (!isTeamAdmin(mine) || mine?.state === "left")
            return reply(403, "Only a team administrator can rank players");
        if (team.state !== "active") return reply(409, "The team must be active");
        const userId = data.user_id;
        if (typeof userId !== "string" || !userId.startsWith("user_"))
            return reply(400, "user_id is required");
        if (typeof data.ranked !== "boolean") return reply(400, "ranked must be true or false");

        const member = graph.relations.find((row) => row.rowKey === userId);
        if (!member || ["left", "pending", "rejecting"].includes(member.state) ||
            !isTeamMember(member) || !(await get("user", userId)))
            return reply(409, "Only current team members can be ranked");

        const ranked = rankedTeamMembers(graph.relations);
        if (!data.ranked) {
            await saveTeamRank(teamId, member, 0);
            await saveTeamRankOrder(teamId, ranked.filter((row) => row.rowKey !== userId));
        } else {
            if (!ranked.some((row) => row.rowKey === userId)) ranked.push(member);
            await saveTeamRankOrder(teamId, ranked);
        }
        await doGuidsToPrivate();
        return reply(200, data.ranked ? "Rank assigned" : "Rank removed", undefined, teamId);
    });
}

app.http("teamRank", {
    methods: ["POST"],
    route: "team/{team_id}/rank",
    authLevel: "anonymous",
    handler: teamRank,
});
