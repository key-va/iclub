import { TableClient } from "@azure/data-tables";
import type { HttpRequest, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doNewGuid } from "./doNewGuid";
import { requestScope } from "./requestScope";

const account = resourceName(resourceSuffix.storageAccount);
const logs = new TableClient(`https://${account}.table.core.windows.net`, "logs", new DefaultAzureCredential(), {
    retryOptions: { maxRetries: 0 }
});

interface ResponseFields {
    success: boolean;
    message: string;
    subject?: string;
}

export async function logResponse(request: HttpRequest, context: InvocationContext, result: unknown) {
    try {
        const { functionName } = context;
        const body = (result as { jsonBody?: ResponseFields })?.jsonBody;
        if (typeof body?.success !== "boolean" || typeof body.message !== "string") return;
        if (body.success && ["systemAbout", "systemManifest", "systemBlobAccess"].includes(functionName)) return;

        const login = body.success && (functionName === "userLogin" || functionName === "userCreate");
        const caller = login ? body.subject : requestScope.getStore()?.callerId;
        const rowKey = doNewGuid("log");
        // Drop entity IDs but retain the action segment on dynamic league routes.
        const ids = new Set(Object.entries(request.params ?? {}).filter(([k]) => k.endsWith("_id")).map(([, v]) => v));
        const action = new URL(request.url).pathname.replace(/^\/api\//, "").split("/")
            .filter(part => part && !ids.has(decodeURIComponent(part))).join("/");

        await logs.createEntity({
            partitionKey: caller || `anonymous_${rowKey.slice(4, 14)}`,
            rowKey, action,
            ...(typeof body.subject === "string" ? { subject: body.subject } : {}),
            success: body.success,
            message: body.message
        }, { abortSignal: AbortSignal.timeout(2000) });
    } catch {
        context.warn("Could not write API activity log", context.functionName);
    }
}
