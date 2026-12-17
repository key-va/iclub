import { app, HttpRequest } from "@azure/functions";
import { client, get, reply } from "../services/clubEntityRequests";
import { doBotVerification } from "../services/doSignatureVerification";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { findOwningClub } from "../services/findOwningClub";
import { acquireGuard } from "../services/operationGuard";
import { recordTarget } from "../services/requestScope";

export async function ladderParticipantActive(request: HttpRequest) {
    const body = await request.json().catch(() => null) as {
        caller_id?: string; signature?: string;
        data?: { participant_id?: string; etag?: string };
    } | null;
    try {
        doBotVerification({ callerId: body?.caller_id, signature: body?.signature });
    } catch {
        return reply(401, "Bot authentication required");
    }
    const id = request.params.ladder_id;
    const { participant_id: participant, etag } = body?.data ?? {};
    if (!id || !/^ladder_[A-Za-z0-9_-]+$/.test(id) || typeof participant !== "string" ||
        !/^(user|pair)_[A-Za-z0-9_-]+$/.test(participant) || typeof etag !== "string" || !etag || etag === "*")
        return reply(400, "Supply a ladder, participant and current relation ETag");
    recordTarget(id);
    const ladder = await get("ladder", id);
    if (!ladder) return reply(404, "Ladder not found");
    const type = ladder.format === "doubles" ? "pair" : "user";
    if (!participant.startsWith(type + "_")) return reply(400, "Participant must match the ladder format");
    if (ladder.state !== "active") return reply(409, "Ladder is not active");
    const guard = await acquireGuard(id, 180000, ladder, () => get("ladder", id));
    if (!guard) return reply(409, "Ladder is busy or changed");
    try {
        const [forward, reverse, entity, club] = await Promise.all([
            get(id, participant), get(participant, id), get(type, participant), findOwningClub(client, id)
        ]);
        if (!entity || forward?.is_participant !== true) return reply(404, "Participant not found");
        if (!club || forward.state !== "cooling" || forward.etag !== etag ||
            reverse?.state !== "cooling" || !reverse.etag)
            return reply(409, "Check the current ladder and cooling participant");
        await guard.renew();
        // The bot decides when cooling ends. A new match or cooling period invalidates its decision.
        await client.updateEntity({ partitionKey: id, rowKey: participant, state: "active" }, "Merge", { etag });
        await client.updateEntity({ partitionKey: participant, rowKey: id, state: "active" }, "Merge", { etag: reverse.etag });
        await doGuidsToPrivate(club);
        return reply(200, "Participant is active", id);
    } catch (error: any) {
        if (error?.statusCode === 412) return reply(409, "Participant changed");
        throw error;
    } finally {
        await guard.release();
    }
}

app.http("ladderParticipantActive", {
    methods: ["POST"], route: "ladder/{ladder_id}/participant-active",
    authLevel: "anonymous", handler: ladderParticipantActive
});
