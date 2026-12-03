import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { createPublicKey } from "crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doClubForOrigin } from "../services/doClubForOrigin";
import { doEnsureClubMember } from "../services/doEnsureClubMember";
import { doNewGuid } from "../services/doNewGuid";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doUpsertAuth } from "../services/doUpsertAuth";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

export async function userLogin(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    let body: { data?: { email?: string; phone?: string; otp?: string; key?: string } };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "Invalid JSON payload" } };
    }

    const { email: rawEmail, phone, otp, key } = body?.data ?? {};
    const email = rawEmail?.trim().toLowerCase();
    const contact = email || phone;

    if (!contact || !otp || !key) {
        return { status: 400, jsonBody: { success: false, message: "email or phone, otp and key are required" } };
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
        return { status: 400, jsonBody: { success: false, message: "key must be a Base64 SPKI EC public key" } };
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

    if (!user || !user.otp || user.otp !== otp) {
        return { status: 401, jsonBody: { success: false, message: "Invalid otp" } };
    }

    const { partitionKey, rowKey, timestamp, etag, otp: used, ...properties } = user;
    const userId = rowKey as string;
    const club = await doClubForOrigin(request.headers?.get("origin") ?? "");
    const deviceId = doNewGuid("device");

    if (club && await doEnsureClubMember(club.clubId, userId)) await doGuidsToPrivate();
    await doUpsertAuth(userId, deviceId, { key });

    // Otp is single use
    await doUpsertAuth("user", userId, properties);

    context.log(`Login for ${userId} with device ${deviceId}`);

    return {
        status: 200,
        jsonBody: {
            success: true,
            message: `Okay, user ${properties.name} logged in`,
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
