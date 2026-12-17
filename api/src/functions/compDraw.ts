import { readRecovery, saveRecovery } from "../services/recovery";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { doUpsertRelation } from "../services/doUpsertRelation";
import { withComp, entrantRows, client, migrateComp, mirrorEntry, props, publishDraw, repairResult, reply, startDraw } from "../services/compActions";

export async function compDraw(request: HttpRequest, context: InvocationContext) {
    return withComp(request, context, async ({ id, elim, admin, members, renewGuard }) => {
        if (!admin) return reply(403, "Only a competition administrator can perform this action");
        await migrateComp(elim, renewGuard);
        const entrants = entrantRows(elim, members);
        if (elim.state === "active" || elim.state === "complete") {
            const current = await readRecovery("comp_result", id);
            if (typeof current?.pending_result === "string")
                await repairResult(id, JSON.parse(current.pending_result), context);
            await publishDraw(id, context, renewGuard);
            return reply(200, "Draw already started", id);
        }
        if (entrants.length < 2) return reply(400, "At least two accepted entrants are required");
        if (elim.state === "drawing" && (await readRecovery("comp_draw", id))?.draw_version !== 1)
            return reply(409, "This draw is unavailable");
        await saveRecovery("comp_draw", id, { draw_version: 1 });
        await client.updateEntity({
            partitionKey: "comp", rowKey: id, state: "drawing",
        }, "Merge");
        for (const member of members) {
            await renewGuard();
            if (member.state === "pending" || member.state === "closed")
                await doUpsertRelation(id, member.rowKey, { ...props(member), state: "closed" });
            else
                await mirrorEntry(member);
        }
        await startDraw(elim, entrants, renewGuard);
        await publishDraw(id, context, renewGuard);
        return reply(200, "Draw started", id);
    });
}

app.http("compDraw", {
    methods: ["POST"],
    route: "comp/{comp_id}/draw",
    authLevel: "anonymous",
    handler: compDraw,
});
