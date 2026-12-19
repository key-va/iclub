import { updateEntry } from "../services/competition";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withOpenComp, entrantRows, clearSeed, reply } from "../helpers/compActions";

export async function compUnseed(request: HttpRequest, context: InvocationContext) {
    return withOpenComp(request, context, true, async ({ id, elim, data, members }) => {
        if (elim.comp_system === "round_robin") return reply(409, "Round robin competitions do not use seeds");
        const entrants = entrantRows(elim, members);
        const member = entrants.find(row => row.rowKey === (elim.format === "doubles" ? data.pair_id : data.user_id));
        if (member?.is_participant !== true)
            return reply(409, "This player is not an accepted entrant");
        await updateEntry(context, id, clearSeed(entrants, member));
        return reply(200, "Seed removed", id);
    });
}

app.http("compUnseed", {
    methods: ["POST"],
    route: "comp/{comp_id}/unseed",
    authLevel: "anonymous",
    handler: compUnseed,
});
