import { signatureFailure } from "../helpers/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { BlobServiceClient, ContainerSASPermissions, generateBlobSASQueryParameters, SASProtocol } from "@azure/storage-blob";
import { doSignatureVerification } from "../helpers/doSignatureVerification";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const account = resourceName(resourceSuffix.storageAccount);
const client = new BlobServiceClient(`https://${account}.blob.core.windows.net`, new DefaultAzureCredential());
const headers = { "Cache-Control": "no-store" };

export async function systemBlobAccess(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as
        { caller_id?: string; device_id?: string; signature?: string; timestamp?: number } | null;
    const timestamp = body?.timestamp;
    if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > 120_000) {
        return { status: 400, headers, jsonBody: { success: false, subject: "REQUEST_EXPIRED", message: "Access request expired. Check the device clock and try again" } };
    }
    if (typeof body?.caller_id !== "string" || !body.caller_id.startsWith("user_") ||
        typeof body.device_id !== "string" || !body.device_id.startsWith("device_") ||
        typeof body.signature !== "string") {
        return { status: 401, headers, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The device could not be verified" } };
    }
    try {
        await doSignatureVerification({
            callerId: body.caller_id, deviceId: body.device_id, signature: body.signature,
            url: request.url, body
        }, context);
    } catch (error) {
        return { ...signatureFailure(error), headers };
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
        return { status: 200, headers, jsonBody: { success: true, message: "Data access granted", result: { sas, expires: expiresOn.getTime() } } };
    } catch {
        context.error("Blob access issuance failed");
        return { status: 503, headers, jsonBody: { success: false, message: "Club data is temporarily unavailable" } };
    }
}

app.http("systemBlobAccess", {
    methods: ["POST"], route: "system/blob-access", authLevel: "anonymous", handler: systemBlobAccess
});
