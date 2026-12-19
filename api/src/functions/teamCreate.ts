import { syncTeam, createManualRounds } from "../services/teams";
import { isSystemAdmin } from "../helpers/requestScope";
import { recordTarget } from "../helpers/requestScope";
import { errorDetails } from "../helpers/diagnostics";
import { isAdmin } from "../helpers/permissions";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, locked, relations, reply, runTeamOperation, teamRequest } from "../helpers/teamActions";
import { doNewGuid } from "../helpers/doNewGuid";
import { doUpsertEntity } from "../helpers/doUpsertEntity";
import { doUpsertRelation } from "../helpers/doUpsertRelation";
import { doGuidsToPrivate } from "../helpers/doGuidsToPrivate";
import { requestClub } from "../helpers/requestClub";
import { providerFor } from "../helpers/trols";
import { doCreateManualRounds, doSyncTeam } from "../helpers/doSyncTeam";
import { teamExternalFields, externalTeamKey } from "../helpers/competitionData";
import { groupTeams } from "../helpers/groupTeams";
import { rankedTeamMembers } from "../helpers/teamRelations";

export async function teamCreate(request: HttpRequest, context: InvocationContext) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const { caller_id, data } = input;
    return runTeamOperation(context, async () => {
        const requester = caller_id.startsWith("user_")
            ? await get("user", caller_id)
            : undefined;
        if (!isSystemAdmin() && !requester) return reply(403, "A user account is required");
        const manual = data.association === "none";
        const roundCount = data.round_count;
        if (typeof data.group_id !== "string" || !data.group_id.startsWith("group_"))
            return reply(400, "Select a group");
        if (data.image !== undefined) return reply(400, "Teams use their group image");
        if (manual && (typeof roundCount !== "number" || !Number.isSafeInteger(roundCount) ||
            roundCount < 1 || roundCount > 100))
            return reply(400, "Number of rounds must be a whole number from 1 to 100");
        if (!manual &&
            ["association", "competition", "section", "team"].some(
                (k) => typeof data[k] !== "string" || !data[k],
            )
        )
            return reply(400, "Complete all competition selections");
        const minToField = data.min_to_field === undefined ? 4 : data.min_to_field;
        if (typeof minToField !== "number" || !Number.isSafeInteger(minToField) || minToField < 1)
            return reply(400, "Enter a minimum team size of at least one player");
        const brand = await requestClub(request, client, data.group_id);
        if (!brand)
            return reply(400, "Open the club website to request a team");
        let mapping;
        try {
            mapping = manual ? undefined : await providerFor("trols").resolve(data);
        } catch (error) {
            context.warn("TROLS selection validation failed", errorDetails(error));
            return reply(
                400,
                "The selected competition or team is no longer available",
            );
        }
        const groupId = data.group_id;
        if (!await get("group", groupId) || !await get(brand.clubId, groupId))
            return reply(404, "Group not found in this club");
        return locked(groupId, async () => {
            const group = await get("group", groupId);
            const members = await relations(groupId);
            if (!isSystemAdmin() && !members.some(row => row.rowKey === caller_id && isAdmin(row)))
                return reply(403, "Only a group admin can import a team");
            if (group?.state !== "active") return reply(409, "The group must be active");
            const teams = await groupTeams(groupId);
            const key = mapping && externalTeamKey(mapping);
            const current = teams.find(row => ["pending", "active", "importing"].includes(String(row.state)));
            const sameSeason = current && (key
                ? current.external_key === key
                : current.manual_round_count === roundCount);
            if (current?.state === "active" && sameSeason) {
                await doGuidsToPrivate(brand.clubId);
                recordTarget(current.rowKey);
                return reply(200, "This team has already been imported", undefined, groupId);
            }
            if (current && !sameSeason)
                return reply(409, "Finish the current import or end the current team before importing another");
            if (key && teams.some(row => row.state === "complete" && row.external_key === key))
                return reply(409, "This team season has already been imported");
            let snapshot;
            if (mapping) {
                try {
                    snapshot = await providerFor(mapping.provider).snapshot(mapping);
                } catch (error) {
                    context.warn("Initial team synchronisation failed", errorDetails(error));
                    return reply(502, "Team details could not be loaded from TROLS. Try the import again");
                }
            }
            const id = current?.rowKey ?? doNewGuid("team");
            recordTarget(id);
            const name = mapping?.name ?? String(group.name);
            if (!current) {
                await doUpsertRelation(id, brand.clubId);
                await doUpsertRelation(groupId, id);
                await doUpsertEntity("team", id, {
                    ...(mapping ? { ...teamExternalFields(mapping), external_key: key } : { manual_round_count: roundCount }),
                    name, min_to_field: minToField, state: "importing"
                });
            }
            return locked(id, async () => {
                if (current?.state === "pending")
                    await client.updateEntity({ partitionKey: "team", rowKey: id, state: "importing" }, "Merge");
                await importMembers(id, members, teams);
                const summary = typeof roundCount === "number" && manual
                    ? await createManualRounds(context, id, brand.clubId, roundCount)
                    : await syncTeam(context, id, snapshot);
                return reply(201, manual ? "Team created" : "Team imported", summary, groupId);
            });
        }, "group");
    });
}

async function importMembers(id: string, members: Awaited<ReturnType<typeof relations>>, teams: Awaited<ReturnType<typeof groupTeams>>) {
    const participants = members.filter(row => row.rowKey.startsWith("user_") &&
        row.is_participant === true && row.state !== "left");
    const participantIds = new Set(participants.map(row => row.rowKey));
    const previous = teams.find(row => row.state === "complete");
    const previousRanks = previous ? rankedTeamMembers(await relations(previous.rowKey))
        .filter(row => participantIds.has(row.rowKey)) : [];
    const ranks = new Map(previousRanks.map((row, index) => [row.rowKey, index + 1]));
    for (const member of participants)
        await doUpsertRelation(id, member.rowKey, {
            is_admin: member.is_admin === true, is_member: true,
            ...(ranks.has(member.rowKey) ? { rank: ranks.get(member.rowKey) } : {})
        });
}

export async function recoverTeamImport(id: string) {
    const links = await relations(id);
    const groups = links.filter(link => link.rowKey.startsWith("group_"));
    const clubs = links.filter(link => link.rowKey.startsWith("club_"));
    if (groups.length !== 1 || clubs.length !== 1) throw Error("Missing import owner");
    const groupId = groups[0].rowKey;
    const clubId = clubs[0].rowKey;
    await locked(groupId, () => locked(id, async () => {
        const team = await get("team", id);
        if (team?.state !== "importing") return;
        if ((await get("group", groupId))?.state !== "active" || !await get(clubId, groupId) || !await get(groupId,id))
            throw Error("Invalid import ownership");
        const teams = await groupTeams(groupId);
        if (teams.some(other => other.rowKey !== id && other.state === "active"))
            throw Error("Another team is active");
        await importMembers(id, await relations(groupId), teams);
        const count = team.manual_round_count;
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 1 && count <= 100)
            await doCreateManualRounds(id, clubId, count);
        else if (team.external_key) await doSyncTeam(id);
        else throw Error("Missing import source");
    }), "group");
}

app.http("teamcreate", {
    methods: ["POST"],
    route: "team/create",
    authLevel: "anonymous",
    handler: teamCreate,
});
