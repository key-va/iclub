import { acquireGuard } from "./operationGuard";
import { errorDetails } from "./diagnostics";
import { isArchived, archivedResponse } from "./permissions";
import { signatureFailure } from "./signatureError";
import { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doSignatureVerification } from "./doSignatureVerification";
import { doSendPush } from "./doSendPush";
import { teamContext } from "./teamRelations";

export const client = new TableClient(
    `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential(),
);
export const reply = (
    status: number,
    message: string,
    result?: object,
    subject?: string,
): HttpResponseInit & { status: number } => ({
    status,
    jsonBody: {
        success: status < 400,
        message,
        ...(result ? { result } : {}),
        ...(subject ? { subject } : {}),
    },
});
export async function brtaImportRestriction(clubId?: string) {
    const club = clubId ? await get("club", clubId) : undefined;
    const venue = club?.play_tennis_venue;
    if (typeof venue !== "string" || !/^[a-z\d-]+$/i.test(venue))
        return reply(403, "Import from BRTA are unavailable for this club.");
}

export async function get(pk: string, rk: string, includeArchived = false) {
    try {
        const row = await client.getEntity(pk, rk);
        // Mutation lookups must never reopen an archived entity.
        return !includeArchived && isArchived(row) ? undefined : row;
    } catch (e: any) {
        if (e.statusCode === 404) return undefined;
        throw e;
    }
}
export async function relations(id: string) {
    const rows = [];
    for await (const row of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${id}` },
    }))
        rows.push(row);
    return rows;
}
export async function push(
    userIds: string[],
    heading: string,
    content: string,
    path: string,
    context: InvocationContext,
) {
    try {
        await doSendPush({ userIds, heading, content, path }, context);
    } catch (error) {
        context.warn("Team push delivery failed", errorDetails(error));
    }
}
export async function locked<T>(teamId: string, action: () => Promise<T>, type: "team" | "group" = "team"): Promise<T> {
    const row = await client.getEntity(type, teamId);
    const guard = await acquireGuard(teamId, 180_000, row, () => client.getEntity(type, teamId));
    if (!guard) throw Object.assign(Error("Update in progress; please retry"), { statusCode: 409 });
    try {
        return await action();
    } finally {
        await guard.release();
    }
}
export async function teamRequest(request: HttpRequest, context: InvocationContext, signed = true) {
    let body: any;
    try {
        body = await request.json();
    } catch {
        return reply(400, "The request could not be read. Please try again");
    }
    const { caller_id, device_id, signature, data = {} } = body ?? {};
    if (!data || typeof data !== "object" || Array.isArray(data))
        return reply(400, "Check the submitted details and try again");
    if (signed) {
        if (
            typeof caller_id !== "string" ||
            !caller_id ||
            !signature ||
            (!device_id && !caller_id.startsWith("bot_"))
        )
            return reply(400, "The request could not be verified");
        try {
            await doSignatureVerification(
                {
                    body,
                    callerId: caller_id,
                    deviceId: device_id,
                    url: request.url,
                    signature,
                },
                context,
            );
        } catch (error) {
            return signatureFailure(error);
        }
    }
    return { caller_id, data };
}

export async function runTeamOperation(context: InvocationContext, operation: () => Promise<HttpResponseInit>) {
    try {
        return await operation();
    } catch (error: any) {
        context.error("Team operation failed", errorDetails(error));
        return reply(
            error.statusCode === 409 ? 409 : 503,
            error.statusCode === 409
                ? "Another update is in progress. Try again shortly"
                : "The update could not be completed. Refresh and try again",
        );
    }
}

type TeamActionInput = {
    teamId: string;
    caller_id: string;
    data: Record<string, unknown>;
    graph: Awaited<ReturnType<typeof teamContext>>;
    team: Awaited<ReturnType<typeof teamContext>>["team"];
    mine: Awaited<ReturnType<typeof get>>;
};

export async function withTeam(
    request: HttpRequest, context: InvocationContext,
    operation: (input: TeamActionInput) => Promise<HttpResponseInit>,
) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const { caller_id, data } = input;
    return runTeamOperation(context, async () => {
        const teamId = request.params.team_id;
        if (typeof teamId !== "string" || !teamId.startsWith("team_"))
            return reply(400, "Select a team");
        const target = await get("team", teamId, true);
        if (!target) return reply(404, "Team not found");
        if (isArchived(target)) return archivedResponse("team");
        return locked(teamId, async () => {
            const graph = await teamContext(teamId);
            const mine = await get(teamId, caller_id);
            return operation({ teamId, caller_id, data, graph, team: graph.team, mine });
        });
    });
}
