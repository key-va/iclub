import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient, ContainerSASPermissions, generateBlobSASQueryParameters, SASProtocol } from "@azure/storage-blob";
import { DeviceSignatureError, doSignatureVerification } from "../services/doSignatureVerification";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const account = resourceName(resourceSuffix.storageAccount);
const client = new BlobServiceClient(`https://${account}.blob.core.windows.net`, new DefaultAzureCredential());
const headers = { "Cache-Control": "no-store" };

export async function systemBlobAccess(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as
        { caller_id?: string; device_id?: string; signature?: string; timestamp?: number } | null;
    const timestamp = body?.timestamp;
    if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > 120_000) {
        return { status: 400, headers, jsonBody: { success: false, message: "Storage access request has expired" } };
    }
    if (typeof body?.caller_id !== "string" || !body.caller_id.startsWith("user_") ||
        typeof body.device_id !== "string" || !body.device_id.startsWith("device_") ||
        typeof body.signature !== "string") {
        return { status: 401, headers, jsonBody: { success: false, message: "A valid device signature is required" } };
    }
    try {
        await doSignatureVerification({
            callerId: body.caller_id, deviceId: body.device_id, signature: body.signature,
            // Bind freshness to the device signature using the existing path signature format.
            url: `${new URL(request.url).pathname}/${timestamp}`
        }, context);
    } catch (error) {
        if (!(error instanceof DeviceSignatureError))
            return { status: 503, headers, jsonBody: { success: false, message: "Device authentication is unavailable" } };
        return { status: 401, headers, jsonBody: { success: false, message: "Device authentication failed" } };
    }
    try {
        const startsOn = new Date(Date.now() - 5 * 60_000);
        const expiresOn = new Date(Date.now() + 30 * 60_000);
        const key = await client.getUserDelegationKey(startsOn, expiresOn);
        const sas = generateBlobSASQueryParameters({
            containerName: "private",
            permissions: ContainerSASPermissions.parse("r"),
            protocol: SASProtocol.Https,
            expiresOn
        }, key, account).toString();
        return { status: 200, headers, jsonBody: { success: true, data: { sas, expires: expiresOn.getTime() } } };
    } catch {
        context.error("Blob access issuance failed");
        return { status: 503, headers, jsonBody: { success: false, message: "Storage access is unavailable" } };
    }
}

app.http("systemBlobAccess", {
    methods: ["POST"], route: "system/blob-access", authLevel: "anonymous", handler: systemBlobAccess
});
