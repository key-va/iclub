import { isSystemAdmin } from "../services/requestScope";
import { recordTarget } from "../services/requestScope";
import { isAdmin } from "../services/permissions";
import { app, type HttpRequest, type InvocationContext } from "@azure/functions";
import { withGroup } from "../services/clubEntityRequests";
import { client, get, locked, reply, runTeamOperation } from "../services/teamActions";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";

export function groupEndTeam(request: HttpRequest, context: InvocationContext) {
    return withGroup(request, context, ({ id, caller_id, data }) =>
        runTeamOperation(context, () => locked(id, async () => {
            const admin = await get(id, caller_id);
            if (!isSystemAdmin() && !isAdmin(admin))
                return reply(403, "Only a group admin can end the team");
            const teamId = data.team_id;
            if (typeof teamId !== "string" || !teamId.startsWith("team_") || !await get(id, teamId))
                return reply(404, "Team not found in this group");
            recordTarget(teamId);
            return locked(teamId, async () => {
                const team = await get("team", teamId);
                if (team?.state !== "active" && team?.state !== "complete") return reply(409, "The team must be active");
                if (team.state === "active") await client.updateEntity({
                    partitionKey: "team", rowKey: teamId, state: "complete", completed_at: new Date().toISOString()
                }, "Merge");
                await doGuidsToPrivate();
                return reply(200, "Team ended", undefined, id);
            });
        }, "group"))
    );
}

app.http("groupEndTeam", {
    methods: ["POST"], route: "group/{group_id}/end-team", authLevel: "anonymous", handler: groupEndTeam
});
