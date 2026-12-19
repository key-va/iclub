import { syncTeam } from "../services/teams";
import { isSystemAdmin } from "../helpers/requestScope";
import { errorDetails } from "../helpers/diagnostics";
import { isAdmin } from "../helpers/permissions";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withTeam, get, push, reply } from "../helpers/teamActions";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { teamMapping } from "../helpers/doSyncTeam";
import { providerFor } from "../helpers/trols";
import { teamAttributes } from "../helpers/competitionData";
import { migrateTeamRelations } from "../helpers/teamRelations";

export async function teamActivate(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, graph, team, caller_id }) => {
        const clubId = graph.clubId;
        if (!clubId || !isSystemAdmin() && !isAdmin(await get(clubId, caller_id)))
            return reply(
                403,
                "Only an administrator of the team’s club can activate this team",
            );
        if (graph.relations.some(row => row.rowKey.startsWith("group_")))
            return reply(409, "Group admins import teams from the group page");
        if (
            team.state !== "pending" &&
            !(team.state === "active" && !team.last_synced)
        )
            return reply(409, "Only a pending team can be activated");
        if (!graph.administrators.length)
            return reply(409, "The team request has no administrator");
        // A failed external fetch leaves approval pending, with no imported records.
        let snapshot;
        try {
            snapshot = await providerFor(
                teamMapping(team).provider,
            ).snapshot(teamMapping(team));
        } catch (error) {
            context.warn("Initial team synchronisation failed", errorDetails(error));
            return reply(
                502,
                "Team details could not be loaded from TROLS. The request is still pending",
            );
        }
        await migrateTeamRelations(graph);
        await doUpsertEntity("team", teamId, {
            ...teamAttributes(team),
            state: "active",
        });
        const summary = await syncTeam(context, teamId, snapshot);
        await push(
            graph.administrators,
            String(team.name),
            "Your team has been accepted and is now live",
            `team/${teamId}`,
            context,
        );
        return reply(200, "Team activated", summary, teamId);
    });
}

app.http("teamActivate", {
    methods: ["POST"],
    route: "team/{team_id}/activate",
    authLevel: "anonymous",
    handler: teamActivate,
});
