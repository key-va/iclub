import type { InvocationContext } from "@azure/functions";

interface ActivityEvent {
    event_id: string;
    caller_id: string;
    action: string;
    target?: string;
    subject?: string;
    message: string;
    success: boolean;
    invocation_id?: string;
    origin?: string;
}

// Delivery is best effort. The mutation has already committed and must not be retried.
export async function doEmitEvent(event: ActivityEvent, context: InvocationContext) {
    const url = process.env.EVENT_URL;
    if (!url) return;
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
        context.warn("Bot event delivery failed", event.action, event.event_id);
    }
}
