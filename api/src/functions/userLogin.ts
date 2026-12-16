import { requireActiveAccount } from "../services/doSignatureVerification";
import { signatureFailure } from "../services/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { createPublicKey } from "crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doClubForOrigin } from "../services/doClubForOrigin";
import { doEnsureClubMember } from "../services/doEnsureClubMember";
import { doNewGuid } from "../services/doNewGuid";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { consumeOtp } from "../services/otpChallenge";
import { doUpsertAuth } from "../services/doUpsertAuth";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

export async function userLogin(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    let body: { data?: { email?: string; phone?: string; proof?: string; key?: string } };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { email: rawEmail, phone, proof, key } = body?.data ?? {};
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    const contact = email || phone;

    if (typeof contact !== "string" || !contact || typeof proof !== "string" || typeof key !== "string" || !key) {
        return { status: 400, jsonBody: { success: false, message: "Enter an email address or phone number and repeat verification" } };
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

    const userId = String(user?.rowKey ?? "");
    const club = await doClubForOrigin(request.headers?.get("origin") ?? "");
    const mailbox = email || String(user?.email ?? "").trim().toLowerCase();
    if (!userId || !mailbox || !await consumeOtp(mailbox, proof, userId)) {
        return { status: 401, jsonBody: { success: false, message: "Verification failed or expired. Request a new code" } };
    }
    try {
        await requireActiveAccount(userId);
    } catch (error) {
        return signatureFailure(error);
    }
    const deviceId = doNewGuid("device");

    if (club && await doEnsureClubMember(club.clubId, userId)) await doGuidsToPrivate();
    await doUpsertAuth(userId, deviceId, { key });

    context.log(`Login for ${userId} with device ${deviceId}`);

    return {
        status: 200,
        jsonBody: {
            success: true,
            message: user?.name ? `${user.name} signed in` : "Signed in",
            subject: userId,
            data: { user_id: userId, device_id: deviceId }
        }
    };
}

app.http("userLogin", {
    methods: ["POST"],
    route: "user/login",
    authLevel: "anonymous",
    handler: userLogin
});
