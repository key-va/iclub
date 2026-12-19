import { botId } from "./requestScope";

// Only send the bot key to this deployment's own Function App.
export async function callAsBot(route: "system/backup" | "message/create",
    data: Record<string, unknown> = {}) {
    const prefix = process.env.RESOURCE_GROUP_PREFIX;
    const signature = process.env.INTRA_CLUB_BOT_KEY;
    if (!prefix || !/^[a-z][a-z0-9]{0,20}$/.test(prefix) ||
        !signature || signature.startsWith("@Microsoft.KeyVault("))
        throw new Error("Bot API settings are unavailable");

    const response = await fetch(`https://${prefix}xfa.azurewebsites.net/api/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caller_id: botId, signature, data }),
        redirect: "error",
        signal: AbortSignal.timeout(180_000)
    });
    const result = await response.json().catch(() => null) as {success?: boolean; message?: string} | null;
    if (!response.ok || result?.success !== true || typeof result.message !== "string")
        throw new Error(`Bot call ${route} failed (${response.status})`);
    return { message: result.message };
}
