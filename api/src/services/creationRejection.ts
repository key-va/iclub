import { emitEvent } from "../helpers/emitEvent";
import { beginRecovery, clearRecovery, migrateRecovery, readRecovery } from "../helpers/recovery";
import { isSystemAdmin } from "../helpers/requestScope";
import { isAdmin, isArchived, archivedResponse } from "../helpers/permissions";
import type { HttpRequest, InvocationContext } from "@azure/functions";
import { odata } from "@azure/data-tables";
import { client, get, relations, reply, signedEntityRequest } from "../helpers/clubEntityRequests";
import { deleteIfPresent, sendRejection, updateIfCurrent } from "../helpers/joinRejection";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { withTeam } from "../helpers/teamActions";

type EntityType = "ladder" | "group" | "comp" | "team";
type Row = NonNullable<Awaited<ReturnType<typeof get>>>;

async function reject(
    type: EntityType, id: string, entity: Row, clubId: string | undefined,
    admins: string[], caller: string, context: InvocationContext,
) {
    if (entity.state !== "pending" && entity.state !== "rejected")
        return reply(409, `Only a pending ${type === "comp" ? "competition" : type} can be rejected`);

    let saved = await readRecovery("creation_rejection", id);
    const club = entity.state === "rejected" ? saved?.rejection_club ?? entity.rejection_club ?? clubId : clubId;
    if (!club || !isSystemAdmin() && !isAdmin(await get(club, caller)))
        return reply(403, `Only a club admin can reject this ${type === "comp" ? "competition" : type}`);
    if (entity.rejection_club || entity.rejection_recipients) {
        await migrateRecovery(client, entity);
        saved = await readRecovery("creation_rejection", id);
    }
    if (entity.state === "pending") {
        saved = await beginRecovery("creation_rejection", id, {
            rejection_club: club, rejection_recipients: admins.join(","),
        });
        if (saved.rejection_club !== club || !await updateIfCurrent(entity, { state: "rejected" })) {
            const latest = await get(type, id, true);
            if (!latest || !["pending", "rejected"].includes(String(latest.state)))
                await clearRecovery("creation_rejection", id, saved.etag);
            return reply(409, "This creation request has already changed");
        }
    }
    const recipients = typeof saved?.rejection_recipients === "string"
        ? saved.rejection_recipients.split(",").filter(Boolean) : admins;

    const related = await relations(id);
    for await (const row of client.listEntities({ queryOptions: { filter: odata`RowKey eq ${id}` } })) {
        if (row.partitionKey !== type && row.partitionKey !== id) related.push(row);
    }
    for (const row of related) await deleteIfPresent(row.partitionKey, row.rowKey);
    const current = await get(type, id);
    if (current?.state !== "rejected")
        return reply(409, "This creation request has already changed");
    if (!await updateIfCurrent(current, { state: "archived" }))
        return reply(409, "This creation request has already changed");
    if (saved) await clearRecovery("creation_rejection", id, saved.etag);
    await doGuidsToPrivate();
    await emitEvent(context, { action: rejectCreation.name, subject: id });
    await sendRejection(
        id, String(entity.name), recipients,
        `Your pending request to create ${entity.name} was rejected. Please review the club rules or reach out to your club admin.`,
        context, caller, club,
    );
    return reply(200, `${type === "comp" ? "Competition" : type[0].toUpperCase() + type.slice(1)} ${entity.name} creation request rejected`, caller);
}

export async function rejectCreation(request: HttpRequest, context: InvocationContext, type: EntityType) {
    if (type === "team") {
        return withTeam(request, context, async ({ teamId, team, graph, caller_id }) => {
            const group = graph.relations.find(row => row.rowKey.startsWith("group_"));
            const admins = group
                ? (await relations(group.rowKey)).filter(row =>
                    row.rowKey.startsWith("user_") && row.is_admin === true && row.state !== "left").map(row => row.rowKey)
                : graph.administrators;
            return reject(type, teamId, team, graph.clubId, admins, caller_id, context);
        });
    }

    const signed = await signedEntityRequest(request, context, type);
    if ("status" in signed) return signed;
    const id = request.params[`${type}_id`];
    if (!id?.startsWith(`${type}_`)) return reply(400, `Select a ${type === "comp" ? "competition" : type}`);
    const entity = await get(type, id, true);
    if (isArchived(entity)) return archivedResponse(type);
    if (!entity) return reply(404, "Requested activity not found");
    const links = await relations(id);
    const clubs = links.filter(row => row.rowKey.startsWith("club_"));
    const admins = links.filter(row => row.rowKey.startsWith("user_") && row.is_admin === true);
    return reject(type, id, entity, clubs.length === 1 ? clubs[0].rowKey : undefined,
        admins.map(row => row.rowKey), signed.caller_id, context);
}
