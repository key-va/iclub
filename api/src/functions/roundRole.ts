import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { setRoundRole } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { errorDetails } from "../helpers/diagnostics";
import { signatureFailure } from "../helpers/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { get, locked, push, relations, reply } from "../helpers/teamActions";
import { doSignatureVerification } from "../helpers/doSignatureVerification";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { isTeamAdmin, isTeamMember } from "../helpers/teamRelations";

export async function roundRole(
    request: HttpRequest,
    context: InvocationContext,
): Promise<HttpResponseInit> {
    let body: any;
    try {
        body = await request.json();
    } catch {
        return reply(400, "The request could not be read. Please try again");
    }
    const { caller_id, device_id, signature, data = {} } = body ?? {};
    if (
        typeof caller_id !== "string" ||
        !caller_id ||
        !signature ||
        (!device_id && !caller_id.startsWith("bot_"))
    )
        return reply(400, "The request could not be verified");
    try {
        await doSignatureVerification(
            {
                body,
                callerId: caller_id,
                deviceId: device_id,
                url: request.url,
                signature,
            },
            context,
        );
    } catch (error) {
        return signatureFailure(error);
    }
    if (!data || typeof data !== "object") return reply(400, "Check the submitted details and try again");
    const id = request.params.round_id;
    const user = data.user_id ?? caller_id;
    const role = data.role;
    if (
        typeof id !== "string" ||
        !id.startsWith("round_") ||
        typeof user !== "string" ||
        !user.startsWith("user_") ||
        !["pending", "available", "unavailable", "selected"].includes(role)
    )
        return reply(400, "Choose a round, player and role");
    try {
        const round = await get("round", id);
        if (!round) return reply(404, "Round not found");
        const owners = (await relations(id)).filter((relation) =>
            relation.rowKey.startsWith("team_"),
        );
        if (owners.length !== 1)
            return reply(409, "The round must belong to a single team");
        const teamId = owners[0].rowKey;
        return await locked(teamId, async () => {
            const team = await get("team", teamId);
            if (team?.state !== "active" || !(await get(teamId, id)))
                return reply(409, "The round must belong to an active team");
            const currentRound = await get("round", id);
            if (!currentRound) return reply(404, "Round not found");
            if (currentRound.state === "eliminated")
                return reply(409, "An eliminated round cannot be changed");
            if (
                currentRound.state === "complete" ||
                (currentRound.state === undefined &&
                    ["completed", "bye", "washout"].includes(String(currentRound.status)))
            )
                return reply(409, "A completed round cannot be changed");
            const membership = await get(teamId, user);
            const caller = await get(teamId, caller_id);
            const previous = await get(id, user);
            if (!isTeamMember(membership) || !previous)
                return reply(
                    403,
                    "Only approved team players have round roles",
                );
            const old = previous.role;
            const admin = isSystemAdmin() || isTeamAdmin(caller);
            if (role === "selected") {
                if (!admin)
                    return reply(
                        403,
                        "Only an administrator can mark a player as playing",
                    );
                if (old !== "available" && old !== "selected")
                    return reply(409, "Only available players can be marked as playing");
            } else if (old === "selected" && role === "available") {
                if (!admin)
                    return reply(403, "Only an administrator can return a player marked as playing to available");
            } else if (user !== caller_id && !isSystemAdmin() && (!admin || role === "pending"))
                return reply(403, "Availability can only be changed by the player concerned");
            if (admin && old === "selected" && role === "unavailable")
                return reply(409, "Return the player to available before marking them out");
            if (old === role) {
                await doUpsertRelation(id, user, { role });
                await doGuidsToPrivate();
                return reply(200, "Round role unchanged", undefined, id);
            }
            if (
                role !== "selected" &&
                (!["available", "unavailable"].includes(role) ||
                    !["pending", "available", "unavailable", "selected"].includes(
                        String(old),
                    ) ||
                    (old === "selected" && role !== "unavailable" && role !== "available"))
            )
                return reply(409, "This role change is not allowed");
            const unavailablePlayer =
                old === "selected" && role === "unavailable"
                    ? await get("user", user)
                    : undefined;
            await doUpsertRelation(id, user, { role });
            await setRoundRole(context, id);
            const roundName =
                currentRound.ext_stage ??
                `Round ${currentRound.ext_number ?? currentRound.number}`;
            if (old === "selected" && role === "unavailable")
                await push(
                    (await relations(teamId))
                        .filter(
                            (r) =>
                                r.rowKey.startsWith("user_") && isTeamAdmin(r),
                        )
                        .map((r) => r.rowKey),
                    String(team.name),
                    `${unavailablePlayer?.name || "A player"} is now out for ${roundName}. A replacement player is needed.`,
                    `round/${id}`,
                    context,
                );
            else if (role === "selected")
                await push(
                    [user],
                    String(team.name),
                    `You are selected to play in ${roundName}.`,
                    `round/${id}`,
                    context,
                );
            return reply(200, "Round role updated", undefined, id);
        });
    } catch (error: any) {
        context.error("Round role update failed", errorDetails(error));
        return reply(
            error.statusCode === 409 ? 409 : 503,
            error.statusCode === 409
                ? "Another update is in progress. Try again shortly"
                : "The round role could not be updated. Refresh and try again",
        );
    }
}
app.http("roundRole", {
    methods: ["POST"],
    route: "round/{round_id}/role",
    authLevel: "anonymous",
    handler: roundRole,
});
