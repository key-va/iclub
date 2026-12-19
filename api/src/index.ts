import { migrateGraphRecovery } from "./helpers/recovery";
import { errorDetails } from "./helpers/diagnostics";
import { busy, enterGraph } from './helpers/graphMaintenance';
import { applyPermissionSubject } from './helpers/permissions';
import { app, type HttpRequest } from '@azure/functions';
import { addSubjectRows } from './helpers/subjectRows';
import { botId, requestScope, runInvocation } from './helpers/requestScope';
import { logResponse } from './helpers/logResponse';

const errors: Record<number, string> = {
    400: "INVALID_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND",
    409: "CONFLICT", 429: "RATE_LIMITED", 502: "BAD_GATEWAY", 503: "UNAVAILABLE"
};
const sydneyHour = new Intl.DateTimeFormat("en-AU", {
    hour: "2-digit", hourCycle: "h23", timeZone: "Australia/Sydney"
});
let migrated = false;
app.setup({
    enableHttpStream: true,
});

app.hook.preInvocation(hook => {
    const context = hook.invocationContext;
    const handler = hook.functionHandler;
    hook.functionHandler = async (...args) => {
        const request = args[0] as HttpRequest;
        if (!request?.method) {
            if (context.functionName !== "batchHourly") return handler(...args);
            // Use the existing exclusive maintenance gate while copying legacy recovery fields.
            if (!migrated) {
                try {
                    migrated = await migrateGraphRecovery(() => enterGraph("backup", context));
                } catch (error) {
                    context.warn("Recovery migration will retry", errorDetails(error));
                }
            }
            if (sydneyHour.format(new Date()) === "02") {
                // Backup needs exclusive access before runHourly registers its writer.
                try {
                    const { callAsBot } = await import("./helpers/callAsBot");
                    await callAsBot("system/backup");
                } catch (error) {
                    context.error("Hourly backup failed", errorDetails(error));
                }
            }
            const { runHourly } = await import("./functions/runIntegrity");
            return runInvocation({ callerId: botId, deliveries: [] }, () => runHourly(context, () => handler(...args)));
        }
        const graphAction = request.method === "POST" &&
            !["userLogin", "userCreate", "clubCreate", "entityGet", "entityList", "systemPush", "systemEmail", "systemBackup", "systemRestore"].includes(context.functionName);
        const origin = graphAction ? request.headers.get("origin") ?? undefined : undefined;
        return runInvocation({ origin, deliveries: [] }, async () => {
            let result;
            try {
                const writer = request.method === "POST" && !/^(system|userLogin|userOtp|userPush|userDevices|entityGet|entityList)/.test(context.functionName);
                const release = writer ? await enterGraph("write", context) : undefined;
                try { result = writer && !release ? busy() : await handler(...args); }
                finally { await release?.(); }
            } catch (error) {
                context.error?.("API request failed", errorDetails(error));
                result = { status: 500, jsonBody: { success: false, subject: "SERVER_ERROR", message: "Unexpected server error" } };
            }
            applyPermissionSubject(result);
            if (origin) await addSubjectRows(result, context);
            const body = result.jsonBody;
            if (typeof body?.success === "boolean") {
                body.subject ??= body.success ? requestScope.getStore()?.callerId ?? context.functionName : errors[result.status] ?? "SERVER_ERROR";
                body.data ??= [];
                await logResponse(request, context, result);
            }
            return result;
        });
    };
});
