import { emitEvent } from "../helpers/emitEvent";
import { includeRecovery } from "../helpers/recovery";
import { type InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { BlobServiceClient } from "@azure/storage-blob";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { busy, enterGraph } from "../helpers/graphMaintenance";
import { errorDetails } from "../helpers/diagnostics";
import type { GraphRow } from "../helpers/doGuidsToPrivate";

const account = resourceName(resourceSuffix.storageAccount);
const credential = new DefaultAzureCredential();
const guids = new TableClient(`https://${account}.table.core.windows.net`, "guids", credential);
const backups = new BlobServiceClient(`https://${account}.blob.core.windows.net`, credential).getContainerClient("backup");

export function backupName(date: Date) {
    const day = new Intl.DateTimeFormat("en-AU", { day: "2-digit", timeZone: "Australia/Sydney" }).format(date);
    return `guids.${day}`;
}

export async function backupGraph(context: InvocationContext) {
    const release = await enterGraph("backup", context);
    if (!release) return busy();
    try {
        const name = backupName(new Date());
        const rows: GraphRow[] = [];
        for await (const entity of guids.listEntities()) {
            const { partitionKey, rowKey, timestamp, etag, "odata.etag": _, ts, et, pk, rk,
                operation_guard, operation_until, operational_until, team_request_until,
                rejection_recipients, withdraw_challenger_etag, withdraw_defender_etag, ...fields } = entity;
            if (!partitionKey || !rowKey) throw new Error("Invalid graph record");
            rows.push({ pk: partitionKey, rk: rowKey, ...fields });
        }
        if (!rows.length) return { status: 409, jsonBody: {
            success: false, subject: "EMPTY_GRAPH", message: "No records to back up"
        } };
        await includeRecovery(rows);
        await backups.getBlockBlobClient(name).uploadData(Buffer.from(JSON.stringify(rows)), {
            blobHTTPHeaders: { blobContentType: "application/json" }
        });
        await emitEvent(context, { action: backupGraph.name, subject: name });
        return { status: 200, jsonBody: {
            success: true, subject: "BACKUP_CREATED", message: `Saved ${rows.length} records to ${name}`,
            result: { name, count: rows.length }
        } };
    } catch (error) {
        context.error("Backup failed", errorDetails(error));
        return { status: 500, jsonBody: { success: false, message: "The backup could not be saved" } };
    } finally { await release(); }
}
