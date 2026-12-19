import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { doBotVerification } from "../helpers/doSignatureVerification";
import { backupGraph } from "../services/backupGraph";
export { backupName } from "../services/backupGraph";

export async function systemBackup(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
    let body: { caller_id?: string; signature?: string };
    try { body = await request.json() as typeof body; }
    catch { return { status: 400, jsonBody: { success: false, message: "The request could not be read" } }; }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch { return { status: 401, jsonBody: { success: false, subject: "INVALID_SIGNATURE", message: "The request could not be verified" } }; }

    return backupGraph(context);
}

app.http("systemBackup", { methods: ["POST"], route: "system/backup", authLevel: "anonymous", handler: systemBackup });
