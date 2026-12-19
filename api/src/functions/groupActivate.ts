import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { activateEntity } from "../services/entities";

export async function groupActivate(request: HttpRequest, context: InvocationContext) {
    return activateEntity(request, context, "group");
}

app.http("groupActivate", {
    methods: ["POST"],
    route: "group/{group_id}/activate",
    authLevel: "anonymous",
    handler: groupActivate,
});
