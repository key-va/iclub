import { createManualRound, doEnsureRoundUsers } from "../services/doSyncTeam";
import { isSystemAdmin } from "../services/requestScope";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, locked, relations, reply, runTeamOperation, teamRequest } from "../services/teamActions";
import { isTeamAdmin } from "../services/teamRelations";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";

export async function roundEnd(request: HttpRequest, context: InvocationContext) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const id = request.params.round_id;
    if (!id?.startsWith("round_")) return reply(400, "Select a round");
    return runTeamOperation(context, async () => {
        if (!await get("round", id)) return reply(404, "Round not found");
        const owners = (await relations(id)).filter(row => row.rowKey.startsWith("team_"));
        if (owners.length !== 1) return reply(409, "The round must belong to a single team");
        const teamId = owners[0].rowKey;
        return locked(teamId, async () => {
            const team = await get("team", teamId);
            if (team?.state !== "active" || !await get(teamId, id))
                return reply(409, "The round must belong to an active team");
            const membership = await get(teamId, input.caller_id);
            if (!isSystemAdmin() && (membership?.state === "left" || !isTeamAdmin(membership)))
                return reply(403, "Only a team administrator can end a round");
            if (typeof team.manual_round_count !== "number")
                return reply(409, "Only manual rounds can be ended");
            const round = await get("round", id);
            if (!round) return reply(404, "Round not found");
            if (round.state !== "pending" && round.state !== "complete")
                return reply(409, "Only a pending round can be ended");
            const clubId = (await relations(teamId)).find(row => row.rowKey.startsWith("club_"))?.rowKey;
            if (!clubId) return reply(409, "The team must belong to a club");
            if (round.state === "pending") {
                // Older seasons may already have later rounds scheduled.
                if (round.number === team.manual_round_count) {
                    const next = team.manual_round_count + 1;
                    const nextId = await createManualRound(teamId, clubId, next);
                    await doEnsureRoundUsers(teamId, false, nextId);
                    await client.updateEntity({ partitionKey: "team", rowKey: teamId, manual_round_count: next }, "Merge");
                }
                await client.updateEntity({ partitionKey: "round", rowKey: id, state: "complete" }, "Merge");
            }
            await doGuidsToPrivate(clubId);
            return reply(200, "Round ended", undefined, id);
        });
    });
}

app.http("roundEnd", {
    methods: ["POST"],
    route: "round/{round_id}/end",
    authLevel: "anonymous",
    handler: roundEnd,
});
