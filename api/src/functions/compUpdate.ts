import { updateCompetition } from "../services/publish";
import { isSystemAdmin } from "../helpers/requestScope";
import { isAdmin } from "../helpers/permissions";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { entityEdits, loadEntity, reply, signedEntityRequest } from "../helpers/clubEntityRequests";
import { doAssetToPublic } from "../helpers/doAssetToPublic";
import { updateIfCurrent } from "../helpers/joinRejection";

export async function compUpdate(request: HttpRequest, context: InvocationContext) {
    const signed = await signedEntityRequest(request, context, "comp");
    if ("status" in signed) return signed;
    const input = await loadEntity(request, "comp", signed);
    if ("status" in input) return input;
    const { id, group: comp, mine } = input;
    if (!isSystemAdmin() && !isAdmin(mine)) return reply(403, "Only a competition administrator can edit this competition");
    if (comp.state !== "pending") return reply(409, "A competition can only be edited while awaiting club approval");

    const edits = entityEdits(signed.data, false);
    if ("status" in edits) return edits;
    const { name, image } = edits;
    if (name !== undefined && !(await updateIfCurrent(comp, { name })))
        return reply(409, "The competition changed. Refresh and try again");
    if (image) await doAssetToPublic(image, `${id}.jpg`);
    await updateCompetition(context, id);
    return reply(200, "Competition updated", id);
}

app.http("compUpdate", {
    methods: ["POST"],
    route: "comp/{comp_id}/update",
    authLevel: "anonymous",
    handler: compUpdate,
});
