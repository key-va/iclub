import { updateEntry } from "../services/competition";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { withOpenComp, notify, props, reply } from "../helpers/compActions";

export async function compJoin(request: HttpRequest, context: InvocationContext) {
    return withOpenComp(request, context, false, async ({ id, elim, caller, user, mine, members }) => {
        if (mine?.is_participant === true) return reply(409, "Already entered in this competition");
        if (mine?.state === "rejecting") return reply(409, "The previous join request is being removed");
        const attributes = mine ? props(mine) : {};
        await updateEntry(context, id, new Map([[caller, { ...attributes, state: "pending", is_participant: false }]]));
        const admins = members.filter(row => row.is_admin === true).map(row => row.rowKey);
        if (admins.length)
            await notify(context, admins, caller, String(elim.name), `${user.name ?? "A player"} has requested to join`, `comp/${id}`, id);
        return reply(200, "Join request submitted", id);
    });
}

app.http("compJoin", {
    methods: ["POST"],
    route: "comp/{comp_id}/join",
    authLevel: "anonymous",
    handler: compJoin,
});
