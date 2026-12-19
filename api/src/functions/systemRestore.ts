import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { doBotVerification } from "../helpers/doSignatureVerification";
import { recordTarget } from "../helpers/requestScope";
import { busy, enterGraph } from "../helpers/graphMaintenance";
import { restoreGraph } from "../services/restoreGraph";

export async function systemRestore(
    request: HttpRequest,
    context: InvocationContext
): Promise<HttpResponseInit> {
    let body: { caller_id?: string; signature?: string; data?: { club_id?: string } };
    try { body = await request.json() as typeof body; }
    catch { return { status: 400, jsonBody: { success: false, message: "The request could not be read. Please try again" } }; }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch { return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } }; }

    const clubId = body.data?.club_id;
    if (typeof clubId !== "string" || !/^club_[a-z0-9_-]{1,250}$/.test(clubId)) {
        return { status: 400, jsonBody: { success: false, message: "Select a club to restore" } };
    }

    recordTarget(clubId);
    const release = await enterGraph("restore", context);
    if (!release) return busy();
    try { return await restoreGraph(clubId, context); }
    finally { await release(); }
}

app.http("systemRestore", {
    methods: ["POST"],
    route: "system/restore",
    authLevel: "anonymous",
    handler: systemRestore
});