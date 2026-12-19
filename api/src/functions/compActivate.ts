import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { activateEntity } from "../services/entities";

export async function compActivate(request: HttpRequest, context: InvocationContext) {
    return activateEntity(request, context, "comp");
}

app.http("compActivate", {
    methods: ["POST"],
    route: "comp/{comp_id}/activate",
    authLevel: "anonymous",
    handler: compActivate,
});
