import { isAdmin } from "../services/permissions";
import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { odata } from "@azure/data-tables";
import { client, get, locked, push, relations, reply, runTeamOperation, teamRequest } from "../services/teamActions";
import { doNewGuid } from "../services/doNewGuid";
import { doUpsertEntity } from "../services/doUpsertEntity";
import { doUpsertRelation } from "../services/doUpsertRelation";
import { doGuidsToPrivate } from "../services/doGuidsToPrivate";
import { doAssetToPublic } from "../services/doAssetToPublic";
import { doClubForOrigin } from "../services/doClubForOrigin";
import { providerFor } from "../services/trols";
import { doCreateManualRounds, doSyncTeam, teamMapping } from "../services/doSyncTeam";
import { teamExternalFields, externalTeamKey } from "../services/competitionData";
import { groupTeams } from "../services/groupTeams";
import { rankedTeamMembers, teamContext } from "../services/teamRelations";

async function saveTeamImage(id: string, clubId: string, image?: Buffer) {
    try {
        await doAssetToPublic(image ?? { publicName: `${clubId}.jpg` }, `${id}.jpg`);
    } catch (error: any) {
        if (image || error?.statusCode !== 404) throw error;
        await doAssetToPublic("icon-00.jpg", `${id}.jpg`);
    }
}

export async function teamCreate(request: HttpRequest, context: InvocationContext) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const { caller_id, data } = input;
    return runTeamOperation(context, async () => {
        const requester = caller_id.startsWith("user_")
            ? await get("user", caller_id)
            : undefined;
        if (!requester) return reply(403, "A user account is required");
        const manual = data.association === "none";
        const roundCount = data.round_count;
        if (manual && data.group_id === undefined) return reply(400, "Select a group");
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
        const brand = await doClubForOrigin(
            request.headers.get("origin") ?? "",
        );
        if (!brand)
            return reply(400, "Open the club website to request a team");
        let mapping;
        try {
            mapping = manual ? undefined : await providerFor("trols").resolve(data);
        } catch (error) {
            context.warn("TROLS selection validation failed", error);
            return reply(
                400,
                "The selected competition or team is no longer available",
            );
        }
        let image: Buffer | undefined;
        if (data.image !== undefined) {
            if (typeof data.image !== "string")
                return reply(400, "Choose a valid team image");
            image = Buffer.from(
                data.image.replace(/^data:image\/jpe?g;base64,/i, ""),
                "base64",
            );
            if (
                image.length > 1024 * 1024 ||
                image[0] !== 255 ||
                image[1] !== 216 ||
                image[2] !== 255
            )
                return reply(400, "Choose a JPEG image of 1 MB or less");
        }
        if (data.group_id !== undefined) {
            const groupId = data.group_id;
            if (typeof groupId !== "string" || !groupId.startsWith("group_"))
                return reply(400, "Select a group");
            if (!await get("group", groupId) || !await get(brand.clubId, groupId))
                return reply(404, "Group not found in this club");
            return locked(groupId, async () => {
                const group = await get("group", groupId);
                const members = await relations(groupId);
                if (!members.some(row => row.rowKey === caller_id && isAdmin(row)))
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
                        context.warn("Initial team synchronisation failed", error);
                        return reply(502, "Team details could not be loaded from TROLS. Try the import again");
                    }
                }
                const id = current?.rowKey ?? doNewGuid("team");
                const name = mapping?.name ?? String(group.name);
                if (!current) {
                    await saveTeamImage(id, brand.clubId, image);
                    await doUpsertRelation(id, brand.clubId);
                    await doUpsertRelation(groupId, id);
                    await doUpsertEntity("team", id, {
                        ...(mapping ? { ...teamExternalFields(mapping), external_key: key } : { manual_round_count: roundCount }),
                        name, min_to_field: minToField, state: "importing", operation_guard: 0
                    });
                }
                return locked(id, async () => {
                    if (current?.state === "pending")
                        await client.updateEntity({ partitionKey: "team", rowKey: id, state: "importing" }, "Merge");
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
                    const summary = typeof roundCount === "number" && manual
                        ? await doCreateManualRounds(id, brand.clubId, roundCount)
                        : await doSyncTeam(id, snapshot);
                    return reply(201, manual ? "Team created" : "Team imported", summary, groupId);
                });
            }, "group");
        }
        if (!mapping) return reply(400, "Select a group");
        // A short club-entity lease protects duplicate checks across independent API instances.
        const club = await client.getEntity("club", brand.clubId);
        if (Number(club.team_request_until) > Date.now())
            return reply(
                409,
                "Another team request is being saved. Try again shortly",
            );
        try {
            await client.updateEntity(
                {
                    partitionKey: "club",
                    rowKey: brand.clubId,
                    team_request_until: Date.now() + 60000,
                },
                "Merge",
                { etag: club.etag },
            );
        } catch (e: any) {
            if (e.statusCode === 412)
                return reply(
                    409,
                    "Another team request is being saved. Try again shortly",
                );
            throw e;
        }
        try {
            // Include incomplete earlier creations too: a failed relation write must not
            // allow another entity for the same external team on a retry.
            for await (const old of client.listEntities({
                queryOptions: {
                    filter: odata`PartitionKey eq ${"team"}`,
                },
            })) {
                if (
                    old.state !== "rejected" && old.manual_round_count === undefined &&
                    (await teamContext(old.rowKey)).clubId ===
                        brand.clubId &&
                    [
                        "provider",
                        "association",
                        "season",
                        "section",
                        "external_team",
                    ].every((k) => teamMapping(old)[k] === mapping[k])
                ) {
                    return reply(
                        409,
                        "This club already has a request for this team",
                        { team_id: old.rowKey },
                        old.rowKey,
                    );
                }
            }
            const id = doNewGuid("team");
            await saveTeamImage(id, brand.clubId, image);
            await doUpsertRelation(id, brand.clubId);
            await doUpsertRelation(id, caller_id, {
                is_admin: true,
                is_member: true,
            });
            await doUpsertEntity("team", id, {
                ...teamExternalFields(mapping),
                name: mapping.name,
                min_to_field: minToField,
                state: "pending",
                external_key: externalTeamKey(mapping),
                operation_guard: 0,
            });
            await doGuidsToPrivate();
            await push(
                (await relations(brand.clubId))
                    .filter(
                        (r) =>
                            r.rowKey.startsWith("user_") &&
                            r.is_admin === true,
                    )
                    .map((r) => r.rowKey),
                mapping.name,
                `${requester.name || "A player"} has requested to create this team`,
                `team/${id}`,
                context,
            );
            return reply(
                201,
                "Team request submitted for club approval",
                undefined,
                id,
            );
        } finally {
            await client.updateEntity(
                {
                    partitionKey: "club",
                    rowKey: brand.clubId,
                    team_request_until: 0,
                },
                "Merge",
            );
        }
    });
}

app.http("teamcreate", {
    methods: ["POST"],
    route: "team/create",
    authLevel: "anonymous",
    handler: teamCreate,
});
