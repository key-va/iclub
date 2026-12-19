import { errorDetails } from "./diagnostics";
import type { InvocationContext } from "@azure/functions";
import { doSendPush } from "./doSendPush";
import { client } from "./clubEntityRequests";

export type Row = Record<string, unknown> & {
    partitionKey?: string;
    rowKey?: string;
    etag?: string;
};

export function pendingApplicant(row: Row | undefined): row is Row {
    return row?.state === "pending" && row.is_participant !== true &&
        row.is_member !== true;
}

export async function updateIfCurrent(row: Row, values: Record<string, unknown>, mode: "Merge" | "Replace" = "Merge") {
    if (!row.partitionKey || !row.rowKey || !row.etag) return false;
    try {
        await client.updateEntity(
            { partitionKey: row.partitionKey, rowKey: row.rowKey, ...values },
            mode,
            { etag: row.etag },
        );
        return true;
    } catch (error: any) {
        if (error?.statusCode === 412 || error?.statusCode === 404) return false;
        throw error;
    }
}

export async function deleteIfPresent(pk: string, rk: string, etag?: string) {
    try {
        await client.deleteEntity(pk, rk, { etag });
        return true;
    } catch (error: any) {
        if (error?.statusCode === 404 || (etag && error?.statusCode === 412)) return false;
        throw error;
    }
}

export async function sendRejection(
    id: string, name: string, userIds: string[], content: string,
    context: InvocationContext, caller?: string, clubId?: string,
) {
    try {
        await doSendPush({
            userIds, exceptUserId: caller, heading: name, content,
            collapseId: id, entityId: id, clubId,
        }, context);
    } catch (error) {
        context.warn("Rejection push delivery failed", errorDetails(error));
    }
}
