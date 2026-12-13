import { app, type HttpRequest, type InvocationContext } from "@azure/functions";
import { membershipAction } from "./membership";

export function groupRemove(request: HttpRequest, context: InvocationContext) {
    return membershipAction(request, context, "group", "leave", true);
}

app.http("groupRemove", {
    methods: ["POST"], route: "group/{group_id}/remove", authLevel: "anonymous", handler: groupRemove
});
