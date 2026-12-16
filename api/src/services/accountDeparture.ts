import type { HttpResponseInit, InvocationContext } from "@azure/functions";
import { get, relations, reply } from "./clubEntityRequests";
import { doUpsertRelation } from "./doUpsertRelation";
import { leaveForAccountDeletion } from "../functions/membership";
import { leaveCompetition } from "../functions/compLeave";
import { forfeitLeagueMatches } from "../functions/league";

// Seeded in shared/sample-data.json. Never identify the fallback by email or name.
export const bootstrapUser = "user_0000-00-00_00-00-00_bootstrap0uz";
type Row = NonNullable<Awaited<ReturnType<typeof get>>>;
const admin = (link: Row) => link.is_admin === true ||
    (link.is_admin === undefined && link.role === "is_admin");

function attributes(row?: Row) {
    const { partitionKey, rowKey, timestamp, etag, ...values } = row ?? {} as Row;
    return values;
}

async function otherAdmins(links: Row[], user: string) {
    const ids: string[] = [];
    for (const link of links) {
        if (link.rowKey.startsWith("user_") && link.rowKey !== user && admin(link)
            && link.state !== "left" && await get("user", link.rowKey)) ids.push(link.rowKey);
    }
    return ids;
}

export async function departAccount(user: string, context: InvocationContext): Promise<HttpResponseInit | undefined> {
    const transfers = new Map<string, string[]>();
    const memberships = [];
    // Resolve every handover before changing any results or permissions.
    for (const link of await relations(user)) {
        const id = link.rowKey;
        const type = id.split("_")[0];
        if (!["club", "team", "group", "league", "ladder", "comp"].includes(type)) continue;
        const entity = await get(type, id);
        const mine = await get(id, user);
        if (!entity || !mine || (mine.state === "left" && !admin(mine))) continue;
        memberships.push({ id, type, entity });
        if (!admin(mine)) continue;
        const links = await relations(id);
        if ((await otherAdmins(links, user)).length) continue;
        if (type === "club") {
            if (!await get("user", bootstrapUser))
                return reply(409, "The backup club administrator is unavailable. Contact support");
            transfers.set(id, [bootstrapUser]);
            continue;
        }
        const clubs = links.filter(row => row.rowKey.startsWith("club_"));
        if (clubs.length !== 1)
            return reply(409, "Assign another administrator before deleting this account");
        const clubLinks = await relations(clubs[0].rowKey);
        const successors = await otherAdmins(clubLinks, user);
        if (!successors.length && clubLinks.some(row => row.rowKey === user && admin(row))
            && await get("user", bootstrapUser)) successors.push(bootstrapUser);
        if (!successors.length)
            return reply(409, "The club needs an administrator before this account can be deleted");
        transfers.set(id, successors);
    }

    for (const [id, successors] of transfers) {
        for (const next of successors) {
            const existing = attributes(await get(id, next));
            if (existing.state === "left") delete existing.state;
            await doUpsertRelation(id, next, { ...existing, is_admin: true });
        }
    }

    for (const { id, type, entity } of memberships) {
        if (type === "ladder" || type === "team" || type === "group") {
            const result = await leaveForAccountDeletion(id, user, type, context);
            if (result.status !== 200) return result;
            continue;
        }
        if (type === "comp" && ["open", "active"].includes(entity.state)) {
            const result = await leaveCompetition(id, user, context);
            if (result.status !== 200) return result;
        }
        if (type === "league" && !await forfeitLeagueMatches(id, user, context))
            return reply(409, "The league is being updated. Try again shortly");
        const { role, ...history } = attributes(await get(id, user));
        await doUpsertRelation(id, user, {
            ...history, state: "left", is_admin: false, is_participant: false, is_member: false
        });
    }
}
