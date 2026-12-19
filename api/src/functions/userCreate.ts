import { createUser, registerDevice } from "../services/accounts";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { createPublicKey } from "crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doClubForOrigin } from "../helpers/doClubForOrigin";
import { doNewGuid } from "../helpers/doNewGuid";
import { consumeOtp } from "../helpers/otpChallenge";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const authsClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

export async function userCreate(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    let body: { data?: { name?: string; email?: string; phone?: string; key?: string; proof?: string } };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { name, email: rawEmail, phone, key, proof } = body?.data ?? {};
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

    if (typeof name !== "string" || !name.trim() || !email || typeof key !== "string" || !key ||
        typeof proof !== "string" || (phone !== undefined && typeof phone !== "string")) {
        return { status: 400, jsonBody: { success: false, message: "Check the name and email address and repeat verification" } };
    }

    try {
        const publicKey = createPublicKey({
            key: Buffer.from(key, "base64"),
            format: "der",
            type: "spki"
        });

        if (publicKey.asymmetricKeyType !== "ec") {
            throw new Error("Not an EC key");
        }
    } catch {
        return { status: 400, jsonBody: { success: false, message: "This device could not be registered. Try signing in again" } };
    }

    // An existing email (or phone) means the caller should log in instead
    const existing = authsClient.listEntities({
        queryOptions: {
            filter: phone
                ? odata`PartitionKey eq 'user' and (email eq ${email} or phone eq ${phone})`
                : odata`PartitionKey eq 'user' and email eq ${email}`,
            select: ["RowKey"]
        }
    });

    for await (const _ of existing) {
        return { status: 409, jsonBody: { success: false, message: "An account already uses this email address or phone number. Please sign in" } };
    }

    const userId = doNewGuid("user");
    const club = await doClubForOrigin(request.headers?.get("origin") ?? "");
    if (!await consumeOtp(email, proof, "")) {
        return { status: 401, jsonBody: { success: false, message: "Verification failed or expired. Request a new code" } };
    }

    await createUser(userId, name, email, phone, club, context);
    let deviceId: string;
    try { deviceId = await registerDevice(userId, key, context); }
    finally { await doGuidsToPrivate(); }

    return {
        status: 201,
        jsonBody: {
            success: true,
            message: `Account created for ${name}`,
            subject: userId,
            result: { user_id: userId, device_id: deviceId }
        }
    };
}

app.http("userCreate", {
    methods: ["POST"],
    route: "user/create",
    authLevel: "anonymous",
    handler: userCreate
});
