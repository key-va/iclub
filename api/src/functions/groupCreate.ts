import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { createEntity } from "../services/entities";

export async function groupCreate(request: HttpRequest, context: InvocationContext) {
    return createEntity(request, context, "group");
}

app.http("groupCreate", {
    methods: ["POST"],
    route: "group/create",
    authLevel: "anonymous",
    handler: groupCreate,
});
