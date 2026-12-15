import { sendAccountNotice } from "../services/sendOtpEmail";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { DeviceSignatureError, doSignatureVerification } from "../services/doSignatureVerification";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const auths = new TableClient(
    `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

export async function userDevices(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as {
        caller_id?: string; device_id?: string; signature?: string; data?: { revokeOthers?: boolean };
    } | null;
    const { caller_id, device_id, signature, data } = body ?? {};
    if (typeof caller_id !== "string" || !caller_id.startsWith("user_") ||
        typeof device_id !== "string" || !device_id.startsWith("device_") ||
        typeof signature !== "string" || typeof data?.revokeOthers !== "boolean") {
        return { status: 400, jsonBody: { success: false, message: "Invalid device request" } };
    }
    try {
        await doSignatureVerification({
            callerId: caller_id, deviceId: device_id, url: request.url, signature, body
        }, context);
    } catch (error) {
        if (!(error instanceof DeviceSignatureError)) throw error;
        return { status: 401, jsonBody: { success: false, message: "Unauthorised" } };
    }

    const devices: string[] = [];
    for await (const row of auths.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${caller_id}`, select: ["RowKey"] }
    })) {
        if (row.rowKey.startsWith("device_")) devices.push(row.rowKey);
    }

    let count = devices.length;
    if (data.revokeOthers && devices.some(id => id !== device_id)) {
        const account = await auths.getEntity<{ email?: string }>("user", caller_id);
        try {
            for (const id of devices) {
                if (id === device_id) continue;
                await auths.deleteEntity(caller_id, id);
                count--;
            }
        } finally {
            const removed = devices.length - count;
            if (removed && account.email) await sendAccountNotice(account.email, removed, context);
        }
    }
    return { status: 200, jsonBody: { success: true, message: "Okay", data: { count } } };
}

app.http("userDevices", {
    methods: ["POST"], route: "user/devices", authLevel: "anonymous", handler: userDevices
});
