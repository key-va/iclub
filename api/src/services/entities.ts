import type { InvocationContext } from "@azure/functions";
import { emitEvent } from "../helpers/emitEvent";
import type { HttpRequest } from "@azure/functions";
import { createEntityRequest, activateEntityRequest } from "../helpers/clubEntityRequests";

export async function createEntity(request: HttpRequest, context: InvocationContext, type: "group" | "comp") {
    return createEntityRequest(request, context, type, subject =>
        emitEvent(context, { action: createEntity.name, subject }));
}

export async function activateEntity(request: HttpRequest, context: InvocationContext, type: "group" | "comp") {
    return activateEntityRequest(request, context, type, subject =>
        emitEvent(context, { action: activateEntity.name, subject }));
}
