import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { createEntity } from "../services/entities";

export async function compCreate(request: HttpRequest, context: InvocationContext) {
    return createEntity(request, context, "comp");
}

app.http("compCreate", {
    methods: ["POST"],
    route: "comp/create",
    authLevel: "anonymous",
    handler: compCreate,
});
