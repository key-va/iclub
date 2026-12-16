import { recordTarget } from "../services/requestScope";
import { app, HttpRequest, InvocationContext, HttpResponseInit } from "@azure/functions";
import { doSignatureVerification } from "../services/doSignatureVerification";
import { signatureFailure } from "../services/signatureError";
import { publishedSnapshot } from "../services/doGuidsToPrivate";
import { subjectRows } from "../services/subjectRows";

const failure = (status: number, message: string) => ({ status, jsonBody: { success: false, message } });

async function read(request: HttpRequest, context: InvocationContext, list: boolean): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as {
        caller_id?: string; device_id?: string; signature?: string;
        data?: { entity_id?: string; entity_type?: string };
    } | null;
    const { caller_id, device_id, signature, data } = body ?? {};
    if (typeof caller_id !== "string" || typeof signature !== "string" ||
        (!caller_id.startsWith("bot_") && typeof device_id !== "string"))
        return failure(400, "The request could not be verified");
    try {
        await doSignatureVerification({ body, callerId: caller_id, deviceId: device_id, signature, url: request.url }, context);
    } catch (error) {
        return signatureFailure(error);
    }

    const key = list ? data?.entity_type : data?.entity_id;
    if (typeof key !== "string" || !(list ? /^[a-z]+$/ : /^[a-z]+_[A-Za-z0-9_-]+$/).test(key))
        return failure(400, list ? "Choose an entity type" : "Choose an entity");

    // Use the same club boundary and public fields as the app's graph.
    if (!list) recordTarget(key);
    const origin = request.headers.get("origin");
    if (!origin) return failure(400, "Open the club website to continue");
    try {
        const snapshot = await publishedSnapshot(origin);
        if (!snapshot.length) return failure(404, "Club not found");
        const rows = list ? snapshot.filter(row => row.pk === key) : subjectRows(snapshot, key);
        if (!list && !rows.length) return failure(404, "Entity not found");
        return { status: 200, jsonBody: {
            success: true, message: list ? "Entities retrieved" : "Entity retrieved",
            subject: key, data: rows
        } };
    } catch {
        return failure(503, "Club data is temporarily unavailable");
    }
}

export const entityGet = (request: HttpRequest, context: InvocationContext) => read(request, context, false);
export const entityList = (request: HttpRequest, context: InvocationContext) => read(request, context, true);
app.http("entityGet", { methods: ["POST"], route: "entity/get", authLevel: "anonymous", handler: entityGet });
app.http("entityList", { methods: ["POST"], route: "entity/list", authLevel: "anonymous", handler: entityList });
