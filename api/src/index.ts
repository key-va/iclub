import { migrateGraphRecovery } from "./services/recovery";
import { errorDetails } from "./services/diagnostics";
import { busy, enterGraph } from './services/graphMaintenance';
import { applyPermissionSubject } from './services/permissions';
import { app, type HttpRequest } from '@azure/functions';
import { addSubjectRows } from './services/subjectRows';
import { requestScope } from './services/requestScope';
import { logResponse, logScheduled } from './services/logResponse';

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
                    const { backupGraph } = await import("./functions/systemBackup");
                    const { success, subject, message } = (await backupGraph(context)).jsonBody;
                    await logScheduled(context, { action: "system/backup", success, subject, message });
                } catch (error) {
                    context.error("Hourly backup failed", errorDetails(error));
                    await logScheduled(context, { action: "system/backup", success: false, message: "Hourly backup failed" });
                }
            }
            const { runHourly } = await import("./services/runIntegrity");
            return runHourly(context, () => handler(...args));
        }
        const graphAction = request.method === "POST" &&
            !["userLogin", "userCreate", "clubCreate", "entityGet", "entityList", "systemPush", "systemEmail", "systemBackup", "systemRestore"].includes(context.functionName);
        const origin = graphAction ? request.headers.get("origin") ?? undefined : undefined;
        return requestScope.run({ origin }, async () => {
            let result;
            try {
                const writer = request.method === "POST" && !/^(system|userLogin|userOtp|userPush|userDevices|entityGet|entityList)/.test(context.functionName);
                const release = writer ? await enterGraph("write", context) : undefined;
                try { result = writer && !release ? busy() : await handler(...args); }
                finally { await release?.(); }
            } catch (error) {
                await logResponse(request, context, { jsonBody: { success: false, message: "Unexpected server error" } });
                throw error;
            }
            applyPermissionSubject(result);
            if (origin) await addSubjectRows(result, context);
            await logResponse(request, context, result);
            return result;
        });
    };
});
