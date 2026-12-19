import type { InvocationContext } from "@azure/functions";
import type { GraphRow } from "./doGuidsToPrivate";
import { botId, requestScope } from "./requestScope";

interface Outcome {
    action: string;
    subject: string;
    target?: string;
    data?: GraphRow[];
}

export async function emitEvent(context: InvocationContext, outcome: Outcome) {
    const url = process.env.EVENT_URL;
    if (!url || url.startsWith("@Microsoft.KeyVault(")) return;
    const scope = requestScope.getStore();
    const event = {
        timestamp: new Date().toISOString(),
        invocation_id: context.invocationId,
        caller_id: scope?.callerId ?? botId,
        action: outcome.action, subject: outcome.subject, target: outcome.target ?? outcome.subject,
        success: true, data: outcome.data ?? []
    };
    const send = () => deliver(url, event, context);
    if (scope?.deliveries) scope.deliveries.push(send);
    else await send();
}

// Delivery is best effort. The committed operation must not be retried.
async function deliver(url: string, event: Outcome, context: InvocationContext) {
    try {
        if (new URL(url).protocol !== "https:") throw new Error();
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(event),
            redirect: "error",
            signal: AbortSignal.timeout(3000)
        });
        if (!response.ok) throw new Error();
    } catch {
        // Fetch errors can contain the signed callback URL.
        context.warn("Bot event delivery failed", event.action, context.invocationId);
    }
}
