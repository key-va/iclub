import { TableClient } from "@azure/data-tables";
import type { HttpRequest, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doNewGuid } from "./doNewGuid";
import { botId, requestScope } from "./requestScope";

const account = resourceName(resourceSuffix.storageAccount);
const logs = new TableClient(`https://${account}.table.core.windows.net`, "logs", new DefaultAzureCredential(), {
    retryOptions: { maxRetries: 0 }
});

interface ResponseFields {
    success: boolean;
    message: string;
    subject?: string;
    result?: { removed?: number };
}

interface Activity extends Omit<ResponseFields, "result"> {
    action: string;
    target?: string;
}

async function writeActivity(context: InvocationContext, caller: string | undefined, activity: Activity) {
    const rowKey = doNewGuid("log");
    try {
        await logs.createEntity({
            partitionKey: caller || `anonymous_${rowKey.slice(4, 14)}`,
            rowKey,
            ...(context.invocationId ? { invocation_id: context.invocationId } : {}),
            ...activity
        }, { abortSignal: AbortSignal.timeout(2000) });
    } catch {
        context.warn("Could not write API activity log", context.functionName);
    }
}

export function logScheduled(context: InvocationContext, activity: Activity) {
    return writeActivity(context, botId, activity);
}

const silentReads = new Set(["systemAbout", "systemManifest", "systemBlobAccess", "entityGet", "entityList"]);
const entityId = /^[a-z]+_[A-Za-z0-9_-]{1,250}$/;

export async function logResponse(request: HttpRequest, context: InvocationContext, result: unknown) {
    try {
        const { functionName } = context;
        const body = (result as { jsonBody?: ResponseFields })?.jsonBody;
        if (typeof body?.success !== "boolean" || typeof body.message !== "string") return;

        const scope = requestScope.getStore();
        const login = body.success && (functionName === "userLogin" || functionName === "userCreate");
        const caller = login ? body.subject : scope?.callerId;
        const ids = Object.entries(request.params ?? {}).filter(([key]) => key.endsWith("_id")).map(([, id]) => id);
        const action = new URL(request.url).pathname.replace(/^\/api\//, "").split("/")
            .filter(part => part && !ids.includes(decodeURIComponent(part))).join("/");
        const target = scope?.target ?? ids.find(id => entityId.test(id)) ??
            (["userDevices", "userPush"].includes(functionName) ? caller : undefined) ??
            (body.success && body.subject && entityId.test(body.subject) ? body.subject : undefined);

        Object.assign(body, { invocation_id: context.invocationId, action, target: target ?? null });
        if (body.success && (silentReads.has(functionName) || (functionName === "userDevices" && !body.result?.removed))) return;
        await writeActivity(context, caller, {
            action,
            ...(target ? { target } : {}),
            ...(typeof body.subject === "string" ? { subject: body.subject } : {}),
            success: body.success,
            message: body.message
        });
    } catch {
        context.warn("Could not prepare API activity log", context.functionName);
    }
}
