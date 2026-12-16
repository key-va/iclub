export class DeviceSignatureError extends Error {
    constructor(
        message: string,
        readonly code: "DEVICE_REVOKED" | "REQUEST_EXPIRED" | "INVALID_SIGNATURE" = "INVALID_SIGNATURE"
    ) {
        super(message);
    }
}

export function signatureFailure(error: unknown) {
    if (error instanceof DeviceSignatureError) {
        return { status: 401, jsonBody: { success: false, subject: error.code, message: error.message } };
    }
    // Storage failures must never invalidate a device session.
    if (error && typeof error === "object" && "statusCode" in error) {
        return { status: 503, jsonBody: { success: false, message: "Device authentication is unavailable" } };
    }
    return { status: 401, jsonBody: { success: false, message: "Unauthorised" } };
}
