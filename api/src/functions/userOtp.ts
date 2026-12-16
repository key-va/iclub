import { errorDetails } from "../services/diagnostics";
import { signatureFailure } from "../services/signatureError";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { OtpLimit, cancelOtp, emailChangeSubject, issueOtp, verifyOtp } from "../services/otpChallenge";

import { doSignatureVerification } from "../services/doSignatureVerification";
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
        jsonBody: { success: false, subject: "RATE_LIMITED", message: error.message }
    };
}

export async function userOtp(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {

    let body: {
        caller_id?: string; device_id?: string; signature?: string;
        data?: { email?: string; phone?: string; changeEmail?: boolean };
    };

    try {
        body = await request.json() as typeof body;
    } catch {
        return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } };
    }

    const { email, phone } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;

    if (typeof contact !== "string" || !contact) {
        return { status: 400, jsonBody: { success: false, message: "Enter an email address or phone number" } };
    }

    let changeSubject: string | undefined;
    if (body.data?.changeEmail === true) {
        const { caller_id, device_id, signature } = body;
        if (typeof caller_id !== "string" || !caller_id.startsWith("user_") ||
            !signature || typeof email !== "string" || !email.trim()) {
            return { status: 400, jsonBody: { success: false, message: "Sign in to change the email address" } };
        }
        try {
            await doSignatureVerification({
                callerId: caller_id, deviceId: device_id, signature, body, url: request.url
            }, context);
        } catch (error) {
            return signatureFailure(error);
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
        return { status: 400, jsonBody: { success: false, message: "Enter a valid email address" } };
    }

    if (changeSubject && user) {
        return { status: 409, jsonBody: { success: false, message: "That email address is already in use" } };
    }
    // Phone login and direct email requests share the destination mailbox limits.
    const mailbox = address.trim().toLowerCase();
    let issued;
    try {
        issued = await issueOtp(mailbox, changeSubject ?? String(user?.rowKey ?? ""));
    } catch (error) {
        return limited(error);
    }
    if (!issued) {
        return { status: 429, headers: { "Retry-After": "30" },
            jsonBody: { success: false, subject: "RATE_LIMITED", message: "Wait 30 seconds before requesting another code" } };
    }
    const { challenge, code } = issued;
    try {
        await sendOtpEmail(address, code);
    } catch (error: any) {
        context.error("OTP email failed", errorDetails(error));
        await cancelOtp(mailbox, challenge).catch(() => context.error("Could not cancel undelivered OTP challenge"));
        return { status: 503, jsonBody: { success: false, message: "The verification email could not be sent. Please try again" } };
    }
    return {
        status: 200,
        headers: { "Cache-Control": "no-store" },
        jsonBody: { success: true, message: "Verification email sent", data: { exists: Boolean(user), challenge } }
    };
}

export async function userOtpVerify(request: HttpRequest): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as
        { data?: { email?: string; phone?: string; challenge?: string; otp?: string } } | null;
    const { email, phone, challenge, otp } = body?.data ?? {};
    const contact = (typeof email === "string" && email.trim().toLowerCase()) || phone;
    if (typeof contact !== "string" || typeof challenge !== "string" || typeof otp !== "string")
        return { status: 400, jsonBody: { success: false, message: "Request a verification code and enter it to continue" } };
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
    let proof;
    try {
        proof = mailbox ? await verifyOtp(mailbox, challenge, otp) : undefined;
    } catch (error) {
        return limited(error);
    }
    if (!proof)
        return { status: 401, jsonBody: { success: false, message: "The code is incorrect or expired. Check the code or request a new one" } };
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
