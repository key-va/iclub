import { branding } from "../services/branding";
import { app, HttpRequest, HttpResponseInit } from "@azure/functions";
import { doClubForOrigin } from "../services/doClubForOrigin";

export async function systemManifest(request: HttpRequest): Promise<HttpResponseInit> {
    const origin = request.query.get("origin");
    let club: Awaited<ReturnType<typeof doClubForOrigin>>;
    try { club = origin ? await doClubForOrigin(origin) : null; }
    catch { return { status: 503, jsonBody: { success: false, message: "Club branding is temporarily unavailable" } }; }
    if (!club) return { status: 404, jsonBody: { success: false, message: "No club is configured for this website" } };
    return {
        status: 200,
        headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" },
        jsonBody: {
            id: `${origin}/`, name: branding.name, short_name: branding.name,
            start_url: `${origin}/`, scope: `${origin}/`, display: "standalone",
            theme_color: club.background, background_color: club.background,
            icons: [
                { src: club.icon192, sizes: "192x192", type: "image/png", purpose: "any" },
                { src: club.icon512, sizes: "512x512", type: "image/png", purpose: "any" }
            ]
        }
    };
}

app.http("systemManifest", { methods: ["GET"], route: "system/manifest", authLevel: "anonymous", handler: systemManifest });
