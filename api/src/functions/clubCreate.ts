import { createClub } from "../services/publish";
import { recordTarget } from "../helpers/requestScope";
import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import sharp from "sharp";
import { doBotVerification } from "../helpers/doSignatureVerification";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { doAssetToPublic } from "../helpers/doAssetToPublic";
import { doAssetFromPublic } from "../helpers/doAssetFromPublic";
import { resourceName, resourceSuffix } from "../stores/resourceNames";

const client = new TableClient(`https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`, "guids", new DefaultAzureCredential());
const maxImageBytes = 2 * 1024 * 1024;
const invalid = (message: string): HttpResponseInit => ({ status: 400, jsonBody: { success: false, message } });

// Bot-key authenticated provisioning; no device/ECDSA signature or Svelte form.
export async function clubCreate(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    let body: { caller_id?: string; signature?: string; data?: Record<string, unknown> };
    try { body = await request.json() as typeof body; }
    catch { return invalid("The request could not be read. Please try again"); }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch { return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } }; }
    if (!body?.data || typeof body.data !== "object" || Array.isArray(body.data)) return invalid("Club details are required");
    const { admin_user_id, image, ...attributes } = body.data;
    const { name, url, foreground, background } = attributes;
    if (typeof name !== "string" || !name.trim()) return invalid("Enter a name");
    if (typeof url !== "string") return invalid("Enter the club website domain only, such as club.example.com");
    const hostname = url.trim().toLowerCase();
    if (hostname.length > 253 || !hostname.includes(".") || !hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
        return invalid("Enter the club website domain only, such as club.example.com");
    }
    const colours = [foreground, background, ...[attributes.foreground_text, attributes.background_text].filter(value => value !== undefined)];
    if (!colours.every(value => typeof value === "string" && /^#[\da-f]{6}$/i.test(value))) return invalid("Choose valid six-digit hex colours for the text and background");
    if (typeof admin_user_id !== "string" || !admin_user_id.startsWith("user_")) return invalid("Select an existing account as club administrator");
    const reserved = new Set(["pk", "rk", "partitionKey", "rowKey", "timestamp", "etag", "ts", "et", "__proto__", "constructor", "prototype", "caller_id", "device_id", "signature"]);
    for (const [key, value] of Object.entries(attributes)) {
        if (reserved.has(key) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return invalid(`The club details contain an unsupported field`);
        if (!["string", "number", "boolean"].includes(typeof value) || (typeof value === "number" && !Number.isFinite(value))) return invalid(`The club details contain an unsupported value`);
    }
    if (typeof image !== "string" || image.length > Math.ceil(maxImageBytes / 3) * 4 + 32) return invalid("Choose a 512 × 512 JPEG image of 2 MB or less");
    const encoded = image.replace(/^data:image\/jpe?g;base64,/i, "");
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return invalid("The image could not be read. Choose a JPEG image");
    const jpeg = Buffer.from(encoded, "base64");
    if (!jpeg.length || jpeg.length > maxImageBytes || jpeg.toString("base64") !== encoded) return invalid("Choose a 512 × 512 JPEG image of 2 MB or less");

    try { await client.getEntity("user", admin_user_id); }
    catch (error: any) {
        if (error?.statusCode === 404) return { status: 404, jsonBody: { success: false, message: "Club administrator account not found" } };
        throw error;
    }
    for await (const row of client.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${"club"} and url eq ${hostname}` } })) {
        return { status: 409, jsonBody: { success: false, message: "Another club already uses this domain", subject: "CLUB_HOSTNAME_TAKEN", result: { club_id: row.rowKey } } };
    }

    let pngs: Buffer[];
    try {
        const source = sharp(jpeg, { limitInputPixels: 512 * 512, failOn: "warning" }).rotate();
        const metadata = await source.metadata();
        if (metadata.format !== "jpeg" || metadata.width !== 512 || metadata.height !== 512) return invalid("Choose a 512 × 512 JPEG image");
        pngs = await Promise.all([180, 192, 512].map(size => source.clone().resize(size, size).png().toBuffer()));
    } catch { return invalid("Choose a valid 512 × 512 JPEG image"); }

    const clubId = doNewGuid("club");
    recordTarget(clubId);
    const assets = [
        { name: `${clubId}.jpg`, content: jpeg },
        ...[180, 192, 512].map((size, index) => ({ name: `${clubId}_${size}.png`, content: pngs[index] }))
    ];
    try {
        // Upload before publishing the graph so a visible club has all its icons.
        for (const asset of assets) await doAssetToPublic(asset.content, asset.name, "public");
        await doUpsertEntity("club", clubId, { ...attributes, name: name.trim(), url: hostname });
        await doUpsertRelation(clubId, admin_user_id, { is_admin: true });
    } catch {
        // These IDs are new: cleanup cannot remove an existing club or user's entity.
        await Promise.allSettled([
            ...assets.map(asset => doAssetFromPublic(asset.name, "public")),
            ...[["club", clubId], [clubId, admin_user_id], [admin_user_id, clubId]].map(async ([pk, rk]) => {
                try { await client.deleteEntity(pk, rk); } catch (error: any) { if (error?.statusCode !== 404) throw error; }
            })
        ]);
        context.error("Club creation failed before publication", clubId);
        return { status: 500, jsonBody: { success: false, message: "Club creation failed", subject: "CLUB_CREATION_FAILED", result: { club_id: clubId } } };
    }
    try { await createClub(context, clubId); }
    catch {
        context.error("Club created but club snapshot export failed", clubId);
        return { status: 503, jsonBody: { success: false, message: "Club created, but publication failed. Republish the club data before trying again", subject: "CLUB_EXPORT_FAILED", result: { club_id: clubId, created: true } } };
    }
    return { status: 201, jsonBody: { success: true, message: `Club ${name.trim()} created`, subject: clubId, result: { club_id: clubId, admin_user_id, assets: assets.map(asset => asset.name) } } };
}

app.http("clubCreate", { methods: ["POST"], route: "club/create", authLevel: "anonymous", handler: clubCreate });
