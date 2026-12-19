import { updateEntry, scoreCompetition } from "../services/competition";
import { readRecovery } from "../helpers/recovery";
import { relations } from "../helpers/clubEntityRequests";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { type CompRequest, withCompetitionMember, get, repairResult, withOpenComp, clearSeed, entrantRows, entryUsers, props, reply } from "../helpers/compActions";

export async function compLeave(request: HttpRequest, context: InvocationContext) {
    return withOpenComp(request, context, false, input => withdrawEntry(input, context));
}

async function withdrawEntry({ id, elim, caller, mine, members }: CompRequest, context: InvocationContext) {
    if (mine?.state === "rejecting") return reply(409, "The join request is being removed");
    if (!mine) return reply(409, "This player is not an accepted entrant");
    if (elim.format === "doubles" && mine.is_participant === true) {
        const entrants = entrantRows(elim, members);
        for (const pair of entrants) {
            const users = await entryUsers(pair.rowKey);
            if (!users.includes(caller)) continue;
            const changes = clearSeed(entrants, pair, { state: "left", is_participant: false });
            for (const member of members.filter(row => users.includes(row.rowKey))) {
                changes.set(member.rowKey, {
                    ...props(member), state: member.rowKey === caller ? "left" : "pending", is_participant: false,
                });
            }
            await updateEntry(context, id, changes);
            return reply(200, "Pair withdrawn", id);
        }
        return reply(409, "Doubles pair not found");
    }
    await updateEntry(context, id, clearSeed(members, mine, { state: "left", is_participant: false }));
    return reply(200, "Entry withdrawn", id);
}

export async function leaveCompetition(id: string, caller: string, context: InvocationContext) {
    return withCompetitionMember(id, caller, {}, async input => {
        const { elim, mine, renewGuard } = input;
        if (!mine) return reply(200, "Entry already withdrawn");
        if (elim.state === "open" && (mine.is_participant || mine.state === "pending"))
            return withdrawEntry(input, context);
        const pending = await readRecovery("comp_result", id);
        if (pending) await repairResult(id, JSON.parse(pending.pending_result), context);
        if (elim.state === "active" && mine.is_participant) {
            for (const link of await relations(caller)) {
                if (!link.rowKey.startsWith("match_") || !await get(id, link.rowKey)) continue;
                await renewGuard();
                if ((await get("match", link.rowKey))?.state !== "active") continue;
                const sides = await relations(link.rowKey);
                const result = await scoreCompetition(elim, link.rowKey, caller, false, "forfeit", {
                    first_id: sides.find(side => side.slot === 1)?.rowKey,
                    second_id: sides.find(side => side.slot === 2)?.rowKey
                }, context);
                if (result.status !== 200) return result;
            }
        }
        return reply(200, "Competition matches settled");
    });
}

app.http("compLeave", {
    methods: ["POST"],
    route: "comp/{comp_id}/leave",
    authLevel: "anonymous",
    handler: compLeave,
});
