import { recordTarget } from "../services/requestScope";
import { app, HttpRequest, InvocationContext, HttpResponseInit } from "@azure/functions";
import { odata } from "@azure/data-tables";
import { doBotVerification } from "../services/doSignatureVerification";
import { graphRow, tableClient, type GraphRow } from "../services/doGuidsToPrivate";

const failure = (status: number, message: string) => ({ status, jsonBody: { success: false, message } });

async function read(request: HttpRequest, context: InvocationContext, list: boolean): Promise<HttpResponseInit> {
    const body = await request.json().catch(() => null) as {
        caller_id?: string; signature?: string;
        data?: { entity_id?: string; entity_type?: string };
    } | null;
    const { caller_id, signature, data } = body ?? {};
    try {
        doBotVerification({ callerId: caller_id, signature });
    } catch {
        return failure(401, "Bot authentication required");
    }

    const key = list ? data?.entity_type : data?.entity_id;
    if (typeof key !== "string" || !(list ? /^[a-z]+$/ : /^[a-z]+_[A-Za-z0-9_-]+$/).test(key))
        return failure(400, list ? "Choose an entity type" : "Choose an entity");

    if (!list) recordTarget(key);
    try {
        const rows: GraphRow[] = [];
        if (!list) {
            const entity = await tableClient.getEntity(key.split("_")[0], key);
            rows.push(graphRow(entity));
        }
        for await (const row of tableClient.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${key}` }
        })) {
            rows.push(graphRow(row));
        }
        return { status: 200, jsonBody: {
            success: true, message: list ? "Entities retrieved" : "Entity retrieved",
            subject: key, data: rows
        } };
    } catch (error: any) {
        if (!list && error?.statusCode === 404) return failure(404, "Entity not found");
        return failure(503, "Club data is temporarily unavailable");
    }
}

export const entityGet = (request: HttpRequest, context: InvocationContext) => read(request, context, false);
export const entityList = (request: HttpRequest, context: InvocationContext) => read(request, context, true);
app.http("entityGet", { methods: ["POST"], route: "entity/get", authLevel: "anonymous", handler: entityGet });
app.http("entityList", { methods: ["POST"], route: "entity/list", authLevel: "anonymous", handler: entityList });
