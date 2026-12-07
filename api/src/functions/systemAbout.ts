import { app, HttpRequest, HttpResponseInit } from "@azure/functions";
import { doClubForOrigin } from "../services/doClubForOrigin";
import { doWebPushConfig } from "../services/doWebPushConfig";

export async function systemAbout(request: HttpRequest): Promise<HttpResponseInit> {
    const origin = request.headers.get("origin");
    let club: Awaited<ReturnType<typeof doClubForOrigin>> = null;
    try {
        if (origin) club = await doClubForOrigin(origin);
    } catch {
        return { status: 503, jsonBody: { success: false, message: "Club lookup is unavailable" } };
    }
    return {
        status: 200,
        headers: { "Cache-Control": "no-store", Vary: "Origin" },
        jsonBody: {
            success: true,
            message: "Okay, Intra Club is up and running",
            data: {
                version: "261125",
                WEB_PUSH_PUBLIC_KEY: doWebPushConfig()?.publicKey ?? null,
                ...(origin ? { club } : {})
            }
        }
    };
}

app.http('systemAbout', {
    methods: ['GET', 'POST'],
    route: "system/about",
    authLevel: 'anonymous',
    handler: systemAbout
});
