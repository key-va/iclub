import { updateEntry } from "../services/competition";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withOpenComp, entrantRows, props, reply } from "../helpers/compActions";

export async function compSeed(request: HttpRequest, context: InvocationContext) {
    return withOpenComp(request, context, true, async ({ id, elim, data, members }) => {
        if (elim.comp_system === "round_robin") return reply(409, "Round robin competitions do not use seeds");
        const entrants = entrantRows(elim, members);
        const member = entrants.find(row => row.rowKey === (elim.format === "doubles" ? data.pair_id : data.user_id));
        if (member?.is_participant !== true)
            return reply(409, "This player is not an accepted entrant");
        const seeds = entrants.filter(row => Number(row.seed) > 0);
        const rank = Number(member.seed ?? 0);
        if (data.swap !== undefined) {
            const swap = data.swap;
            if (!swap || typeof swap !== "object" || Array.isArray(swap))
                return reply(400, "Only adjacent seeds can be swapped");
            const { entrant_id, from, to } = swap as Record<string, unknown>;
            if (typeof entrant_id !== "string" || typeof from !== "number" || typeof to !== "number" ||
                !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < 1 || Math.abs(from - to) !== 1)
                return reply(400, "Select the adjacent player and both seed positions");
            const adjacent = seeds.find(row => row.rowKey === entrant_id);
            if (!adjacent || adjacent.rowKey === member.rowKey)
                return reply(409, "This entrant cannot swap seeds with that player");
            const adjacentRank = Number(adjacent.seed);
            if (!(rank === from && adjacentRank === to) && !(rank === to && adjacentRank === from))
                return reply(409, "The seeds have changed. Refresh and try again");
            await updateEntry(context, id, new Map([
                [member.rowKey, { ...props(member), seed: to }],
                [adjacent.rowKey, { ...props(adjacent), seed: from }]
            ]));
            return reply(200, "Seeds swapped", id);
        }
        if (!rank && seeds.length >= 8) return reply(409, "All eight seeds are assigned");
        await updateEntry(context, id, new Map([[member.rowKey, { ...props(member), seed: rank || seeds.length + 1 }]]));
        return reply(200, "Seed assigned", id);
    });
}

app.http("compSeed", {
    methods: ["POST"],
    route: "comp/{comp_id}/seed",
    authLevel: "anonymous",
    handler: compSeed,
});
