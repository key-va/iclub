import { app } from '@azure/functions';

import { withSubjectRows } from './services/subjectRows';

app.setup({
    enableHttpStream: true,
});

// Keep authentication and provisioning response payloads intact.
app.hook.preInvocation(hook => {
    const { functionName } = hook.invocationContext;
    if (["userLogin", "userCreate", "clubCreate"].includes(functionName)) return;
    const handler = hook.functionHandler;
    hook.functionHandler = async (...args) => {
        const request = args[0] as { method?: string; headers?: Headers } | undefined;
        const origin = request?.method === "POST" && request.headers?.get("origin");
        if (!origin) return handler(...args);
        return withSubjectRows(origin, () => handler(...args), hook.invocationContext);
    };
});
