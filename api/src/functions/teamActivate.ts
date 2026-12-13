import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withTeam, get, locked, relations, push, reply } from "../services/teamActions";
import { doUpsertEntity } from "../services/doUpsertEntity";
import { doCreateManualRounds, doSyncTeam, teamMapping } from "../services/doSyncTeam";
import { providerFor } from "../services/trols";
import { teamAttributes } from "../services/competitionData";
import { doUpsertRelation } from "../services/doUpsertRelation";
import { groupTeams } from "../services/groupTeams";
import { migrateTeamRelations, rankedTeamMembers } from "../services/teamRelations";

export async function teamActivate(request: HttpRequest, context: InvocationContext) {
    return withTeam(request, context, async ({ teamId, graph, team, caller_id }) => {
        const clubId = graph.clubId;
        if (!clubId || (await get(clubId, caller_id))?.is_admin !== true)
            return reply(
                403,
                "Only the associated club administrator can activate this team",
            );
        const groupLink = graph.relations.find(row => row.rowKey.startsWith("group_"));
        if (groupLink) {
            if (team.state !== "pending" && team.state !== "importing")
                return reply(409, "Only a pending team can be activated");
            const groupId = groupLink.rowKey;
            return locked(groupId, async () => {
                if ((await get("group", groupId))?.state !== "active")
                    return reply(409, "The group must be active");
                const manualRoundCount = team.manual_round_count;
                const manual = typeof manualRoundCount === "number";
                let snapshot;
                try {
                    if (!manual) {
                        const mapping = teamMapping(team);
                        snapshot = await providerFor(mapping.provider).snapshot(mapping);
                    }
                } catch (error) {
                    context.warn("Initial team synchronisation failed", error);
                    return reply(502, "TROLS could not be loaded. Retry approval.");
                }
                const members = (await relations(groupId)).filter(row => row.rowKey.startsWith("user_") &&
                    row.is_participant === true && row.state !== "left");
                const memberIds = new Set(members.map(row => row.rowKey));
                const previous = (await groupTeams(groupId)).find(row => row.state === "complete");
                const previousRanks = previous ? rankedTeamMembers(await relations(previous.rowKey))
                    .filter(row => memberIds.has(row.rowKey)) : [];
                const ranks = new Map(previousRanks.map((row, index) => [row.rowKey, index + 1]));
                for (const member of members)
                    await doUpsertRelation(teamId, member.rowKey, {
                        is_admin: member.is_admin === true, is_member: true,
                        ...(ranks.has(member.rowKey) ? { rank: ranks.get(member.rowKey) } : {})
                    });
                if (!manual)
                    await doUpsertEntity("team", teamId, { ...teamAttributes(team), state: "importing" });
                const summary = manual
                    ? await doCreateManualRounds(teamId, clubId, manualRoundCount)
                    : await doSyncTeam(teamId, snapshot);
                await push(members.filter(row => row.is_admin === true).map(row => row.rowKey),
                    String(team.name), "Your team has been accepted and is now live", `group/${groupId}`, context);
                return reply(200, "Team activated", summary, groupId);
            }, "group");
        }
        if (
            team.state !== "pending" &&
            !(team.state === "active" && !team.last_synced)
        )
            return reply(409, "Only a pending team can be activated");
        if (!graph.administrators.length)
            return reply(409, "Team request has no administrator");
        // A failed external fetch leaves approval pending, with no imported records.
        let snapshot;
        try {
            snapshot = await providerFor(
                teamMapping(team).provider,
            ).snapshot(teamMapping(team));
        } catch (error) {
            context.warn("Initial team synchronisation failed", error);
            return reply(
                502,
                "TROLS could not be loaded; the team is still pending. Retry approval.",
            );
        }
        await migrateTeamRelations(graph);
        await doUpsertEntity("team", teamId, {
            ...teamAttributes(team),
            state: "active",
        });
        const summary = await doSyncTeam(teamId, snapshot);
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
