import { applyPermissionSubject } from './services/permissions';
import { app, type HttpRequest } from '@azure/functions';
import { addSubjectRows } from './services/subjectRows';
import { requestScope } from './services/requestScope';
import { logResponse } from './services/logResponse';

app.setup({
    enableHttpStream: true,
});

app.hook.preInvocation(hook => {
    const context = hook.invocationContext;
    const handler = hook.functionHandler;
    hook.functionHandler = async (...args) => {
        const request = args[0] as HttpRequest;
        if (!request?.method) return handler(...args);
        const graphAction = request.method === "POST" &&
            !["userLogin", "userCreate", "clubCreate", "entityGet", "entityList", "systemPush", "systemEmail"].includes(context.functionName);
        const origin = graphAction ? request.headers.get("origin") ?? undefined : undefined;
        return requestScope.run({ origin }, async () => {
            let result;
            try {
                result = await handler(...args);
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
