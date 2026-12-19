import { archivedResponse } from "./permissions";

export class ArchivedAccountError extends Error {}

export class DeviceSignatureError extends Error {
    constructor(
        message: string,
        readonly code: "DEVICE_REVOKED" | "REQUEST_EXPIRED" | "INVALID_SIGNATURE" = "INVALID_SIGNATURE"
    ) {
        super(message);
    }
}

export function signatureFailure(error: unknown) {
    if (error instanceof ArchivedAccountError) return archivedResponse("account");
    if (error instanceof DeviceSignatureError) {
        const message = {
            DEVICE_REVOKED: "This device is no longer registered. Please sign in again",
            REQUEST_EXPIRED: "Request expired. Check the device clock and try again",
            INVALID_SIGNATURE: "The request could not be verified"
        }[error.code];
        return { status: 401, jsonBody: { success: false, subject: error.code, message } };
    }
    // Storage failures must never invalidate a device session.
    if (error && typeof error === "object" && "statusCode" in error) {
        return { status: 503, jsonBody: { success: false, message: "Device authentication is unavailable" } };
    }
    return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } };
}
