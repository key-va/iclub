import { isSystemAdmin } from "../services/requestScope";
import { isArchived, archivedResponse } from "../services/permissions";
import { signatureFailure } from "../services/signatureError";
import { sendAccountNotice } from "../services/sendOtpEmail";
import { consumeOtp, emailChangeSubject } from "../services/otpChallenge";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { doSignatureVerification } from "../services/doSignatureVerification";
import { doUpsertEntity } from "../services/doUpsertEntity";
import { doUpsertAuth } from "../services/doUpsertAuth";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doAssetToPublic } from "../services/doAssetToPublic";

const maxImageBytes = 1024 * 1024;

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const credential = new DefaultAzureCredential();
const endpoint = `https://${storageAccount}.table.core.windows.net`;
const guidsClient = new TableClient(endpoint, "guids", credential);
const authsClient = new TableClient(endpoint, "auths", credential);

export async function userUpdate(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    const userId = request.params.user_id;

    let body: {
        caller_id?: string;
        device_id?: string;
        signature?: string;
        data?: { name?: string; email?: string; proof?: string; phone?: string; image?: string };
    };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { caller_id, device_id, signature, data } = body ?? {};

    if (typeof caller_id !== "string" || !caller_id || (!device_id && !caller_id.startsWith("bot_")) || !signature) {
        return { status: 400, jsonBody: { success: false, message: "The request could not be verified" } };
    }

    // 1. Verify the request signature
    try {
        await doSignatureVerification(
            { body, callerId: caller_id, deviceId: device_id, url: request.url, signature },
            context
        );
    } catch (error) {
        return signatureFailure(error);
    }

    // 2. Fetch the target entity
    let entity: Record<string, unknown>;

    try {
        entity = await guidsClient.getEntity("user", userId);
        if (isArchived(entity)) return archivedResponse("user");
    } catch (err: any) {
        if (err?.statusCode === 404) {
            return { status: 404, jsonBody: { success: false, message: "User not found" } };
        }
        throw err;
    }

    // 3. Only a user may update themselves
    if (!isSystemAdmin() && caller_id !== userId) {
        return { status: 403, jsonBody: { success: false, message: "Only the account owner can update this profile" } };
    }

    const name = data?.name?.trim();
    const email = typeof data?.email === "string" ? data.email.trim().toLowerCase() : "";
    const phone = data?.phone?.replace(/[\s\-().+]/g, "");

    if (data?.name !== undefined && !name) {
        return { status: 400, jsonBody: { success: false, message: "Enter a name" } };
    }

    if (data?.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { status: 400, jsonBody: { success: false, message: "Enter a valid email address" } };
    }

    if (phone && !/^\d{8,15}$/.test(phone)) {
        return { status: 400, jsonBody: { success: false, message: "Enter a phone number with 8 to 15 digits, including the country code" } };
    }

    // Optional profile image: a Base64 JPEG (raw or as a data URL)
    let image: Buffer | undefined;

    if (data?.image) {
        image = Buffer.from(data.image.replace(/^data:image\/jpe?g;base64,/i, ""), "base64");

        if (image.length === 0 || image.length > maxImageBytes) {
            return { status: 400, jsonBody: { success: false, message: "Choose a JPEG image of 1 MB or less" } };
        }

        const isJpeg = image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;

        if (!isJpeg) {
            return { status: 400, jsonBody: { success: false, message: "Choose a JPEG image of 1 MB or less" } };
        }
    }

    // Email and phone identify a login, so they must stay unique
    for (const [field, value] of [["email", email], ["phone", phone]] as const) {
        if (!value) continue;

        const matches = authsClient.listEntities({
            queryOptions: {
                filter: field === "email"
                    ? odata`PartitionKey eq 'user' and email eq ${value}`
                    : odata`PartitionKey eq 'user' and phone eq ${value}`,
                select: ["RowKey"]
            }
        });

        for await (const match of matches) {
            if (match.rowKey !== userId) {
                return { status: 409, jsonBody: { success: false, message: field === "email" ? "That email address is already in use" : "That phone number is already in use" } };
            }
        }
    }

    if (email && (typeof data?.proof !== "string" ||
        !await consumeOtp(email, data.proof, emailChangeSubject(userId)))) {
        return { status: 400, jsonBody: { success: false, message: "Request a new code to verify the new email address" } };
    }

    // 4. Apply the changes (merge over what exists)
    if (name) {
        const { partitionKey, rowKey, timestamp, etag, ...attributes } = entity;
        await doUpsertEntity("user", userId, { ...attributes, name });
    }

    let auth: Record<string, unknown> = {};

    try {
        auth = await authsClient.getEntity("user", userId);
    } catch (err: any) {
        if (err?.statusCode !== 404) throw err;
    }

    const { partitionKey: _pk, rowKey: _rk, timestamp: _ts, etag: _et, ...authAttributes } = auth;

    await doUpsertAuth("user", userId, {
        ...authAttributes,
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(phone ? { phone } : {})
    });

    if (email && typeof auth.email === "string" && auth.email.trim() && auth.email.trim().toLowerCase() !== email) {
        await sendAccountNotice(auth.email.trim(), "email", context);
    }

    if (image) {
        await doAssetToPublic(image, `${userId}.jpg`);
    }

    // 5. Publish
    await doGuidsToPrivate();

    context.log(`Updated user ${userId}`);

    // 6. Respond
    const displayName = name ?? entity.name;
    return {
        status: 200,
        jsonBody: {
            success: true,
            message: displayName ? `Profile updated for ${displayName}` : "Profile updated",
            subject: userId
        }
    };
}

app.http("userUpdate", {
    methods: ["POST"],
    route: "user/{user_id}/update",
    authLevel: "anonymous",
    handler: userUpdate
});
