import { drawCompetition } from "../services/competition";
import { acquireGuard } from "../helpers/operationGuard";
import { migrateRecovery, readRecovery } from "../helpers/recovery";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { withComp, entrantRows, client, get, entryLinks as competitionEntries, migrateComp, mirrorEntry, props, publishDraw, repairResult, reply } from "../helpers/compActions";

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
        await client.updateEntity({
            partitionKey: "comp", rowKey: id, state: "drawing",
        }, "Merge");
        await finishDraw(id, elim, entrants, members, renewGuard, context);
        return reply(200, "Draw started", id);
    });
}

type CompRow = NonNullable<Awaited<ReturnType<typeof get>>>;
async function finishDraw(id: string, elim: CompRow, entrants: CompRow[], members: CompRow[],
    renewGuard: () => Promise<void>, context: InvocationContext) {
    for (const member of members) {
        await renewGuard();
        if (member.state === "pending" || member.state === "closed")
            await doUpsertRelation(id, member.rowKey, { ...props(member), state: "closed" });
        else
            await mirrorEntry(member);
    }
    await drawCompetition(context, elim, entrants, renewGuard);
    await publishDraw(id, context, renewGuard);
}

export async function recoverCompetition(id: string, context: InvocationContext) {
    const comp = await get("comp", id);
    if (!comp || !["drawing","active","complete"].includes(String(comp.state))) return;
    const guard = await acquireGuard(id, 300_000, comp, () => get("comp", id));
    if (!guard) return;
    try {
        await migrateRecovery(client, comp);
        await migrateComp(comp, guard.renew);
        if (comp.state === "drawing") {
            const members = await competitionEntries(id);
            const entrants = entrantRows(comp, members);
            if (entrants.length < 2 || !["elimination","round_robin"].includes(String(comp.comp_system ?? comp.competition_type)))
                throw Error("Incomplete competition draw inputs");
            await finishDraw(id, comp, entrants, members, guard.renew, context);
        }
        const result = await readRecovery("comp_result", id);
        if (result) await repairResult(id, JSON.parse(result.pending_result), context);
        if (await readRecovery("draw_notifications", id)) await publishDraw(id, context, guard.renew);
    } finally { await guard.release(); }
}

app.http("compDraw", {
    methods: ["POST"],
    route: "comp/{comp_id}/draw",
    authLevel: "anonymous",
    handler: compDraw,
});
