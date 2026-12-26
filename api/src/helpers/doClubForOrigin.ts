import { branding } from "./branding";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storage = resourceName(resourceSuffix.storageAccount);
const client = new TableClient(`https://${storage}.table.core.windows.net`, "guids", new DefaultAzureCredential());

// Branding is selected by the visiting origin, not by membership or ladder relations.
export async function doClubForOrigin(origin: string) {
    let url: URL;
    try { url = new URL(origin); } catch { return null; }
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.origin !== origin) return null;
    for await (const row of client.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${"club"} and url eq ${url.hostname}` } })) {
        if (row.url !== url.hostname) continue;
        const {
            partitionKey, rowKey, timestamp, etag, team_request_until, operation_guard, operation_until, operational_until,
            ...attributes
        } = row;
        const colour = (value: unknown, fallback: string) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value) ? value : fallback;
        return {
            clubId: row.rowKey,
            entity: { ...attributes, pk: "club", rk: row.rowKey },
            name: String(row.name || branding.name),
            foreground: colour(row.foreground, branding.foreground),
            background: colour(row.background, branding.background),
            foregroundText: colour(row.foreground_text, branding.foregroundText),
            backgroundText: colour(row.background_text, branding.backgroundText),
            icon: `https://${storage}.blob.core.windows.net/public/${row.rowKey}.jpg`,
            icon180: `https://${storage}.blob.core.windows.net/public/${row.rowKey}_180.png`,
            icon192: `https://${storage}.blob.core.windows.net/public/${row.rowKey}_192.png`,
            icon512: `https://${storage}.blob.core.windows.net/public/${row.rowKey}_512.png`
        };
    }
    return null;
}
