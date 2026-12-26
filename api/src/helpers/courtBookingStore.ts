import { bookingReference } from "./bookingData";
import { TableClient, odata } from "@azure/data-tables";
import { DefaultAzureCredential } from "@azure/identity";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { errorDetails } from "./diagnostics";

const endpoint = `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`;
const credential = new DefaultAzureCredential();
export const bookings = new TableClient(endpoint, "ops", credential);
const legacy = new TableClient(endpoint, "auths", credential);
export const partition = "court_booking";

async function read(table: TableClient, id: string) {
    try {
        return await table.getEntity(partition, id);
    } catch (error) {
        if (errorDetails(error).status !== 404) throw error;
    }
}

export function selectionKey(id: string, caller: string) {
    return id + "|" + caller;
}

export async function clearSelections(id: string) {
    const filter = odata`PartitionKey eq ${partition} and RowKey ge ${id + "|"} and RowKey lt ${id + "}"}`;
    for await (const row of bookings.listEntities({ queryOptions: { filter } })) {
        if (row.status !== "pending") continue;
        try {
            await bookings.deleteEntity(partition, row.rowKey, { etag: row.etag });
        } catch (error) {
            if (![404, 412].includes(Number(errorDetails(error).status))) throw error;
        }
    }
}

// Carry forward old claims before allowing another request to reach Play Tennis.
export async function migrateBooking(id: string) {
    const row = await read(legacy, id);
    if (!row) return;
    const { etag, timestamp, "odata.etag": metadata, ...fields } = row;
    try {
        await bookings.createEntity({ ...fields, partitionKey: partition, rowKey: id });
    } catch (error) {
        if (errorDetails(error).status !== 409) throw error;
        const current = await read(bookings, id);
        if (!current || !((row.claim && row.claim === current.claim) ||
            (bookingReference(row) && bookingReference(row) === bookingReference(current)))) throw error;
    }
    try {
        await legacy.deleteEntity(partition, id, { etag });
    } catch (error) {
        if (errorDetails(error).status !== 404) throw error;
    }
}

// Inline references are legacy only. Hourly integrity checks linked bookings before clearing their claims.
export async function purgeBooking(id: string, reference: unknown) {
    if (!reference || typeof reference !== "string") return;
    try {
        await migrateBooking(id);
        const row = await read(bookings, id);
        if (row?.status === "confirmed" && bookingReference(row) === reference && row.etag)
            await bookings.deleteEntity(partition, id, { etag: row.etag });
    } catch (error) {
        console.warn("Court booking cleanup deferred", id, errorDetails(error));
    }
}
