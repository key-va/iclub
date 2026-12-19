// SDK exceptions may contain URLs, credentials, request bodies or contact details.
export function errorDetails(error: unknown) {
    const value = error as { code?: unknown; statusCode?: unknown; status?: unknown } | null;
    const code = value?.code;
    const status = value?.statusCode ?? value?.status;
    return {
        ...(typeof code === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) ? { code } : {}),
        ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {})
    };
}
