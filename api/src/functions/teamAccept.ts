import { acceptTeamMember } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withTeam, get, push, reply } from "../helpers/teamActions";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { doEnsureRoundUsers } from "../helpers/doSyncTeam";
import { isTeamAdmin } from "../helpers/teamRelations";

export async function teamAccept(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, team, mine, data, graph }) => {
        if (graph.relations.some(row => row.rowKey.startsWith("group_")))
            return reply(409, "Manage membership on the group page");
        if (team.state !== "active") return reply(409, "The team must be active");
        if (!isSystemAdmin() && !isTeamAdmin(mine)) return reply(403, "Only a team administrator can perform this action");
        const user = data.user_id;
        if (typeof user !== "string" || !user.startsWith("user_"))
            return reply(400, "Select a player");
        const membership = await get(teamId, user);
        if (membership?.is_member === true) {
            await doEnsureRoundUsers(teamId);
            await doGuidsToPrivate();
            return reply(
                200,
                "Player already accepted. Round assignments refreshed",
            );
        }
        if (
            membership?.state !== "pending" ||
            !(await get("user", user))
        )
            return reply(
                409,
                "This player needs a pending membership request",
            );
        await doUpsertRelation(teamId, user, { is_member: true });
        await doEnsureRoundUsers(teamId);
        await acceptTeamMember(context, teamId);
        await push(
            [user],
            String(team.name),
            "Your team membership has been accepted",
            `team/${teamId}`,
            context,
        );
        return reply(200, "Player accepted", undefined, teamId);
    });
}

app.http("teamAccept", {
    methods: ["POST"],
    route: "team/{team_id}/accept",
    authLevel: "anonymous",
    handler: teamAccept,
});
