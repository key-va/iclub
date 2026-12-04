import { InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import webpush from "web-push";
import { doClubForOrigin } from "./doClubForOrigin";
import { doWebPushConfig, isPushEndpoint } from "./doWebPushConfig";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storage = resourceName(resourceSuffix.storageAccount);
const credential = new DefaultAzureCredential();
const tableUrl = `https://${storage}.table.core.windows.net`;
const client = new TableClient(tableUrl, "auths", credential);
const graph = new TableClient(tableUrl, "guids", credential);

// Follow ownership links only. Participants and shared pairs must not carry
// a notification into clubs that are unrelated to the event.
const parentTypes: Record<string, string[]> = {
    ladder: ["club"],
    comp: ["club"],
    team: ["club"],
    group: ["club"],
    round: ["team", "comp"],
    match: ["ladder", "comp", "team", "round"],
};

async function ownerOf(entityId: string): Promise<string | undefined> {
    const visited = new Set([entityId]);
    const clubs = new Set<string>();
    for (const id of visited) {
        const type = id.split("_")[0];
        if (type === "club") {
            clubs.add(id);
            continue;
        }
        const allowed = parentTypes[type];
        if (!allowed) continue;
        for await (const row of graph.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${id}` } })) {
            if (row.rowKey && allowed.includes(row.rowKey.split("_")[0])) visited.add(row.rowKey);
        }
    }
    return clubs.size === 1 ? [...clubs][0] : undefined;
}

export interface PushMessage {
    userIds: string[];
    exceptUserId?: string;
    heading: string;
    content: string;
    path: string;
    collapseId?: string;
    // Use the entity behind a generic link, or the saved club after deletion.
    entityId?: string;
    clubId?: string;
}

// Best effort, as before. A notification failure must never fail the user's action.
export async function doSendPush(message: PushMessage, context?: InvocationContext): Promise<boolean> {
    try {
        const vapidDetails = doWebPushConfig();
        if (!vapidDetails) { context?.warn("WEB_PUSH_VAPID_KEYS is not configured; push not sent."); return false; }
        const recipients = new Set(message.userIds.filter(id => id !== message.exceptUserId));
        if (!recipients.size) return false;
        const entityId = message.entityId ?? message.path.replace(/^\/+/, "").split(/[/?#]/)[1] ?? "";
        const clubId = message.clubId ?? await ownerOf(entityId);
        if (!clubId) {
            context?.warn(`Web Push skipped: no unique owning club for ${entityId || message.path}.`);
            return false;
        }
        const club = await graph.getEntity<{ url?: string }>("club", clubId);
        if (!club.url) {
            context?.warn(`Web Push skipped: no configured URL for ${clubId}.`);
            return false;
        }
        const origin = `https://${club.url}`;
        const brand = await doClubForOrigin(origin);
        if (brand?.clubId !== clubId) {
            context?.warn(`Web Push skipped: invalid club origin for ${clubId}.`);
            return false;
        }
        const url = new URL(`/${message.path.replace(/^\/+/, "")}`, origin);
        if (url.origin !== origin) return false;

        const seen = new Set<string>();
        let accepted = false;
        for (const userId of recipients) {
            for await (const row of client.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${userId} and origin eq ${origin}` } })) {
                const endpoint = row.push_endpoint as string;
                if (row.origin !== origin || !row.rowKey?.startsWith("device_") || !isPushEndpoint(endpoint) || seen.has(endpoint)) continue;
                seen.add(endpoint);
                try {
                    await webpush.sendNotification({ endpoint, keys: { p256dh: String(row.push_p256dh), auth: String(row.push_auth) } }, JSON.stringify({
                        title: message.heading, body: message.content, url: url.href,
                        icon: brand.icon,
                        badge: brand.icon,
                        tag: message.collapseId
                    }), { vapidDetails, TTL: 86400, timeout: 10000 });
                    accepted = true;
                } catch (err: any) {
                    if (err?.statusCode === 404 || err?.statusCode === 410) {
                        // Conditional merge protects a subscription refreshed during sending.
                        try { await client.updateEntity({ partitionKey: row.partitionKey, rowKey: row.rowKey, push_endpoint: "", push_p256dh: "", push_auth: "" }, "Merge", { etag: row.etag }); }
                        catch { context?.warn("Could not clear expired push subscription."); }
                    } else context?.warn(`Web Push failed (${err?.statusCode ?? "network/configuration"}).`);
                }
            }
        }
        return accepted;
    } catch { context?.warn("Web Push dispatch failed."); return false; }
}
