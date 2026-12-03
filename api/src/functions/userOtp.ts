import { app, HttpRequest, HttpResponseInit } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { issueOtp, verifyOtp } from "../services/otpChallenge";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

export async function userOtp(request: HttpRequest): Promise<HttpResponseInit> {

    let body: { data?: { email?: string; phone?: string } };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "Invalid JSON payload" } };
    }

    const { email, phone } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;

    if (typeof contact !== "string" || !contact) {
        return { status: 400, jsonBody: { success: false, message: "email or phone is required" } };
    }

    const entities = tableClient.listEntities({
        queryOptions: {
            filter: odata`PartitionKey eq 'user' and (email eq ${contact} or phone eq ${contact})`
        }
    });

    let user: Record<string, unknown> | undefined;

    for await (const entity of entities) {
        user = entity;
        break;
    }

    const challenge = await issueOtp(contact, String(user?.rowKey ?? ""));
    return {
        status: 200,
        headers: { "Cache-Control": "no-store" },
        jsonBody: { success: true, message: "OTP requested", data: { exists: Boolean(user), challenge } }
    };
}

export async function userOtpVerify(request: HttpRequest): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as
        { data?: { email?: string; phone?: string; challenge?: string; otp?: string } } | null;
    const { email, phone, challenge, otp } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;
    if (typeof contact !== "string" || typeof challenge !== "string" || typeof otp !== "string")
        return { status: 400, jsonBody: { success: false, message: "Contact, challenge and code are required" } };
    const proof = await verifyOtp(contact, challenge, otp);
    if (!proof)
        return { status: 401, jsonBody: { success: false, message: "Invalid or expired code. Request a new code if needed." } };
    return {
        status: 200,
        headers: { "Cache-Control": "no-store" },
        jsonBody: { success: true, message: "Code verified", data: { proof } }
    };
}

app.http("userOtp", {
    methods: ["POST"],
    route: "user/otp",
    authLevel: "anonymous",
    handler: userOtp
});

app.http("userOtpVerify", {
    methods: ["POST"], route: "user/otp/verify", authLevel: "anonymous", handler: userOtpVerify
});
