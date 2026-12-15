import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { confirmationFor, OtpLimit, cancelOtp, emailChangeSubject, issueOtp, verifyOtp } from "../services/otpChallenge";

import { DeviceSignatureError, doSignatureVerification } from "../services/doSignatureVerification";
import { sendOtpEmail } from "../services/sendOtpEmail";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "auths",
    new DefaultAzureCredential()
);

function limited(error: unknown): HttpResponseInit {
    if (!(error instanceof OtpLimit)) throw error;
    return {
        status: 429, headers: { "Retry-After": String(error.retryAfter) },
        jsonBody: { success: false, message: error.message }
    };
}

interface OtpBody {
    caller_id?: string; device_id?: string; signature?: string;
    data?: {
        email?: string; phone?: string; changeEmail?: boolean;
        operation?: string; target?: string; challenge?: string; otp?: string;
    };
}

async function confirmationRequest(request: HttpRequest, body: OtpBody, context: InvocationContext, verify: boolean): Promise<HttpResponseInit> {
    const { caller_id, device_id, signature } = body;
    const { operation, target, challenge, otp } = body.data ?? {};
    if (typeof caller_id !== "string" || !caller_id.startsWith("user_") ||
        typeof device_id !== "string" || !device_id || !signature ||
        (operation !== "delete-account" && operation !== "revoke-devices" && operation !== "change-email") ||
        (operation === "change-email" && (typeof target !== "string" || !target.trim()))) {
        return { status: 400, jsonBody: { success: false, message: "Invalid confirmation request" } };
    }
    try {
        await doSignatureVerification({ callerId: caller_id, deviceId: device_id, signature, body, url: request.url }, context);
    } catch (error) {
        if (!(error instanceof DeviceSignatureError)) throw error;
        return { status: 401, jsonBody: { success: false, message: "Unauthorised" } };
    }
    const confirmation = await confirmationFor(caller_id, device_id, operation,
        operation === "change-email" ? target?.trim().toLowerCase() : "");
    if (!confirmation) return { status: 400, jsonBody: { success: false, message: "No registered email address" } };
    const { mailbox, subject } = confirmation;
    if (!verify) return deliver(mailbox, subject, true, context);
    if (typeof challenge !== "string" || typeof otp !== "string")
        return { status: 400, jsonBody: { success: false, message: "Challenge and code are required" } };
    return verifyCode(mailbox, challenge, otp, subject);
}

export async function userOtp(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    let body: OtpBody;

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "Invalid JSON payload" } };
    }

    if (body?.data?.operation !== undefined) return confirmationRequest(request, body, context, false);
    const { email, phone } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;

    if (typeof contact !== "string" || !contact) {
        return { status: 400, jsonBody: { success: false, message: "email or phone is required" } };
    }

    let changeSubject: string | undefined;
    if (body.data?.changeEmail === true) {
        const { caller_id, device_id, signature } = body;
        if (typeof caller_id !== "string" || !caller_id.startsWith("user_") ||
            !signature || typeof email !== "string" || !email.trim()) {
            return { status: 400, jsonBody: { success: false, message: "A signed email change is required" } };
        }
        try {
            await doSignatureVerification({
                callerId: caller_id, deviceId: device_id, signature, body, url: request.url
            }, context);
        } catch (error) {
            if (!(error instanceof DeviceSignatureError)) throw error;
            return { status: 401, jsonBody: { success: false, message: "Unauthorised" } };
        }
        changeSubject = emailChangeSubject(caller_id);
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

    const address = typeof email === "string" && email.trim()
        ? contact
        : user?.email;
    if (typeof address !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
        return { status: 400, jsonBody: { success: false, message: "A valid email address is required" } };
    }

    if (changeSubject && user) {
        return { status: 409, jsonBody: { success: false, message: "That email is already in use" } };
    }
    // Phone login and direct email requests share the destination mailbox limits.
    const mailbox = address.trim().toLowerCase();
    return deliver(mailbox, changeSubject ?? String(user?.rowKey ?? ""), Boolean(user), context);
}

async function deliver(mailbox: string, subject: string, exists: boolean, context: InvocationContext) {
    let issued;
    try {
        issued = await issueOtp(mailbox, subject);
    } catch (error) {
        return limited(error);
    }
    if (!issued) {
        return { status: 429, headers: { "Retry-After": "30" },
            jsonBody: { success: false, message: "Please wait 30 seconds before requesting another code" } };
    }
    const { challenge, code } = issued;
    try {
        await sendOtpEmail(mailbox, code);
    } catch (error: any) {
        context.error("OTP email failed", { code: error?.code, statusCode: error?.statusCode });
        await cancelOtp(mailbox, challenge).catch(() => context.error("Could not cancel undelivered OTP challenge"));
        return { status: 503, jsonBody: { success: false, message: "Could not send the verification email. Please retry." } };
    }
    return {
        status: 200,
        headers: { "Cache-Control": "no-store" },
        jsonBody: { success: true, message: "Verification email sent", data: { exists, challenge } }
    };
}

export async function userOtpVerify(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as OtpBody | null;
    if (body?.data?.operation !== undefined) return confirmationRequest(request, body, context, true);
    const { email, phone, challenge, otp } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;
    if (typeof contact !== "string" || typeof challenge !== "string" || typeof otp !== "string")
        return { status: 400, jsonBody: { success: false, message: "Contact, challenge and code are required" } };
    let mailbox = contact;
    if (typeof email !== "string" || !email.trim()) {
        mailbox = "";
        for await (const user of tableClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq 'user' and phone eq ${contact}`, select: ["email"] }
        })) {
            if (typeof user.email === "string") mailbox = user.email.trim().toLowerCase();
            break;
        }
    }
    return verifyCode(mailbox, challenge, otp);
}

async function verifyCode(mailbox: string, challenge: string, otp: string, subject?: string): Promise<HttpResponseInit> {
    let proof;
    try {
        proof = mailbox ? await verifyOtp(mailbox, challenge, otp, subject) : undefined;
    } catch (error) {
        return limited(error);
    }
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
