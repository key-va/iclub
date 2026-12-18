import { includeRecovery } from "../services/recovery";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { BlobServiceClient } from "@azure/storage-blob";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doBotVerification } from "../services/doSignatureVerification";
import { busy, enterGraph } from "../services/graphMaintenance";
import { errorDetails } from "../services/diagnostics";
import type { GraphRow } from "../services/doGuidsToPrivate";

const account = resourceName(resourceSuffix.storageAccount);
const credential = new DefaultAzureCredential();
const guids = new TableClient(`https://${account}.table.core.windows.net`, "guids", credential);
const backups = new BlobServiceClient(`https://${account}.blob.core.windows.net`, credential).getContainerClient("backup");

export function backupName(date: Date) {
    const day = new Intl.DateTimeFormat("en-AU", { day: "2-digit", timeZone: "Australia/Sydney" }).format(date);
    return `guids.${day}`;
}

export async function systemBackup(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    let body: { caller_id?: string; signature?: string };
    try { body = await request.json() as typeof body; }
    catch { return { status: 400, jsonBody: { success: false, message: "The request could not be read" } }; }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch { return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } }; }

    return backupGraph(context);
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
        return { status: 200, jsonBody: {
            success: true, subject: "BACKUP_CREATED", message: `Saved ${rows.length} records to ${name}`,
            data: { name, count: rows.length }
        } };
    } catch (error) {
        context.error("Backup failed", errorDetails(error));
        return { status: 500, jsonBody: { success: false, message: "The backup could not be saved" } };
    } finally { await release(); }
}

app.http("systemBackup", { methods: ["POST"], route: "system/backup", authLevel: "anonymous", handler: systemBackup });
