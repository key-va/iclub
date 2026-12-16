import { isSystemAdmin } from "../services/requestScope";
import { errorDetails } from "../services/diagnostics";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withTeam, reply } from "../services/teamActions";
import { doSyncTeam } from "../services/doSyncTeam";
import { isTeamMember } from "../services/teamRelations";

export async function teamSync(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, team, mine }) => {
        if (team.state !== "active") return reply(409, "The team must be active");
        if (!isSystemAdmin() && !isTeamMember(mine)) return reply(403, "Only approved team members can refresh data");
        if (team.manual_round_count !== undefined) return reply(409, "This team has no external schedule to refresh");
        try {
            const summary = await doSyncTeam(teamId);
            return reply(
                200,
                `Team schedule refreshed. ${summary.created} ${summary.created === 1 ? "record" : "records"} created, ${summary.updated} updated`,
                summary,
            );
        } catch (error) {
            context.warn("Team synchronisation failed", errorDetails(error));
            return reply(
                502,
                "Team refresh failed. Player roles and messages are unchanged. Refresh and try again",
            );
        }
    });
}

app.http("teamSync", {
    methods: ["POST"],
    route: "team/{team_id}/sync",
    authLevel: "anonymous",
    handler: teamSync,
});
