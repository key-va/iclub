import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doBotVerification } from "../services/doSignatureVerification";
import { signatureFailure } from "../services/signatureError";
import { doSendPush } from "../services/doSendPush";
import { sendEmail } from "../services/sendOtpEmail";
import { recordTarget } from "../services/requestScope";

const account = resourceName(resourceSuffix.storageAccount);
const auths = new TableClient(`https://${account}.table.core.windows.net`, "auths", new DefaultAzureCredential());
const user = (id: unknown): id is string => typeof id === "string" && /^user_[\w-]{1,200}$/.test(id);
const text = (value: unknown, limit: number): value is string =>
    typeof value === "string" && value.length <= limit && !!value.trim() && !value.includes("\0");
const reply = (status: number, subject: string, message: string) =>
    ({ status, jsonBody: { success: status < 300, subject, message } });

async function deliver(request: HttpRequest, context: InvocationContext, channel: "email" | "push") {
    let body;
    try { body = await request.json() as { caller_id?: string; signature?: string; data?: Record<string, unknown> }; }
    catch { return reply(400, "INVALID_REQUEST", "The request could not be read"); }
    try { doBotVerification({ callerId: body?.caller_id, signature: body?.signature }); }
    catch (error) { return signatureFailure(error); }
    const data = body?.data;
    const heading = channel === "email" ? data?.subject : data?.title;
    if (!text(heading, 200) || /[\r\n]/.test(heading) || !text(data?.message, channel === "email" ? 10000 : 500))
        return reply(400, "INVALID_REQUEST", "Provide a valid heading and message");

    if (channel === "email") {
        const id = data.user_id;
        if (!user(id)) return reply(400, "INVALID_USER", "Select a recipient");
        recordTarget(id);
        let email;
        try { email = (await auths.getEntity<{ email?: string }>("user", id)).email; }
        catch (error: any) {
            if (error?.statusCode !== 404) return reply(503, "DELIVERY_UNAVAILABLE", "Email is temporarily unavailable");
        }
        if (!email?.trim()) return reply(404, "NOT_FOUND", "No email address found for this account");
        try { await sendEmail(email.trim(), heading.trim(), data.message.trim()); }
        catch { return reply(502, "DELIVERY_FAILED", "Email could not be sent"); }
        return reply(200, id, "Email sent");
    }

    const { user_ids, entity_id, club_id, path } = data;
    if (!Array.isArray(user_ids) || !user_ids.length || user_ids.length > 100 || !user_ids.every(user))
        return reply(400, "INVALID_USER", "Select up to 100 recipients");
    if (club_id !== undefined && (typeof club_id !== "string" || !/^club_[\w-]{1,200}$/.test(club_id)))
        return reply(400, "INVALID_CLUB", "Select a club");
    const target = entity_id ?? club_id;
    if (typeof target !== "string" || !/^[a-z]+_[\w-]{1,200}$/.test(target) ||
        (path !== undefined && (typeof path !== "string" || !/^[\w-]+(\/[\w-]+)*$/.test(path) || path.length > 300)))
        return reply(400, "INVALID_REQUEST", "Select a valid notification destination");
    recordTarget(target);
    const sent = await doSendPush({
        userIds: user_ids, heading: heading.trim(), content: data.message.trim(),
        entityId: target, clubId: typeof club_id === "string" ? club_id : undefined,
        path: typeof path === "string" ? path : undefined
    }, context);
    return sent ? reply(200, target, "Notification sent")
        : reply(409, "PUSH_NOT_SENT", "No device accepted the notification");
}

export const systemEmail = (request: HttpRequest, context: InvocationContext) => deliver(request, context, "email");
export const systemPush = (request: HttpRequest, context: InvocationContext) => deliver(request, context, "push");

app.http("systemEmail", { methods: ["POST"], route: "system/email", authLevel: "anonymous", handler: systemEmail });
app.http("systemPush", { methods: ["POST"], route: "system/push", authLevel: "anonymous", handler: systemPush });
