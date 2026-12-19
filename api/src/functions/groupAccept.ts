import { acceptGroupMember } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { isAdmin } from "../helpers/permissions";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, reply, withGroup } from "../helpers/clubEntityRequests";
import { locked, runTeamOperation } from "../helpers/teamActions";
import { addCurrentTeamMember, groupTeams } from "../helpers/groupTeams";
import { pendingApplicant, updateIfCurrent } from "../helpers/joinRejection";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";

export async function groupAccept(request: HttpRequest, context: InvocationContext) {
    return withGroup(request, context, ({ id, group, caller_id, data, notify }) => runTeamOperation(context, () => locked(id, async () => {
        const mine = await get(id, caller_id);
        if (group.state !== "active") return reply(409, "The group must be active");
        if (!isSystemAdmin() && !isAdmin(mine))
            return reply(403, "Only a group admin can accept a player");
        const userId = data.user_id;
        if (
            typeof userId !== "string" ||
            !userId.startsWith("user_") ||
            !(await get("user", userId))
        )
            return reply(400, "Select a player");
        const applicant = await get(id, userId);
        if (applicant?.is_participant === true && applicant.state !== "left") {
            const inverse = await get(userId, id);
            const team = (await groupTeams(id)).find(row => row.state === "active" || row.state === "importing");
            if (inverse?.is_participant === true && !team)
                return reply(409, "This player has no pending join request");
            const { partitionKey, rowKey, timestamp, etag, ...attributes } = applicant;
            await client.upsertEntity({ partitionKey: userId, rowKey: id, ...attributes }, "Replace");
            await addCurrentTeamMember(id, userId, applicant.is_admin === true);
            await doGuidsToPrivate();
            return reply(200, "Player accepted", id);
        }
        if (!pendingApplicant(applicant))
            return reply(409, "This player has no pending join request");
        const { partitionKey, rowKey, etag, timestamp, state, ...attributes } =
            applicant;
        const membership = { ...attributes, is_participant: true };
        if (!(await updateIfCurrent(applicant, membership, "Replace")))
            return reply(409, "This join request has already changed");
        await client.upsertEntity({ partitionKey: userId, rowKey: id, ...membership }, "Replace");
        await addCurrentTeamMember(id, userId, applicant.is_admin === true);
        await acceptGroupMember(context, id);
        await notify(
            [userId],
            String(group.name),
            "Your request to join has been accepted",
            id,
        );
        return reply(200, "Player accepted", id);
    }, "group")));
}

app.http("groupAccept", {
    methods: ["POST"],
    route: "group/{group_id}/accept",
    authLevel: "anonymous",
    handler: groupAccept,
});
