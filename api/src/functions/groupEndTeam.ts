import { endTeam } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { recordTarget } from "../helpers/requestScope";
import { isAdmin } from "../helpers/permissions";
import { app, type HttpRequest, type InvocationContext } from "@azure/functions";
import { withGroup } from "../helpers/clubEntityRequests";
import { client, get, locked, relations, reply, runTeamOperation } from "../helpers/teamActions";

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
                if (team.state === "active" && typeof team.manual_round_count === "number") {
                    for (const link of await relations(teamId)) {
                        if (link.rowKey.startsWith("round_") && (await get("round", link.rowKey))?.state === "pending")
                            await client.updateEntity({ partitionKey: "round", rowKey: link.rowKey, state: "complete" }, "Merge");
                    }
                }
                if (team.state === "active") await client.updateEntity({
                    partitionKey: "team", rowKey: teamId, state: "complete", completed_at: new Date().toISOString()
                }, "Merge");
                await endTeam(context, teamId);
                return reply(200, "Team ended", undefined, id);
            });
        }, "group"))
    );
}

app.http("groupEndTeam", {
    methods: ["POST"], route: "group/{group_id}/end-team", authLevel: "anonymous", handler: groupEndTeam
});
