import { createHash } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient, odata } from "@azure/data-tables";
import { resourceName, resourceSuffix } from "../stores/resourceNames";
import { doNewGuid } from "./doNewGuid";
import { doUpsertEntity } from "./doUpsertEntity";
import { doUpsertRelation } from "./doUpsertRelation";
import { doGuidsToPrivate } from "./doGuidsToPrivate";
import { CompetitionSnapshot, TeamMapping } from "./competitionProvider";
import { providerFor } from "./trols";
import {
    teamMapping,
    teamAttributes,
    roundRecord,
    roundCondition,
    type TeamRoundImport,
} from "./competitionData";
export { teamMapping } from "./competitionData";
import {
    isTeamMember,
    teamContext,
    migrateTeamRelations,
} from "./teamRelations";

const client = new TableClient(
    `https://${resourceName(resourceSuffix.storageAccount)}.table.core.windows.net`,
    "guids",
    new DefaultAzureCredential(),
);
export const externalRoundKey = (mapping: TeamMapping, round: number | string) =>
    JSON.stringify([
        mapping.provider,
        mapping.association,
        mapping.season,
        mapping.section,
        mapping.external_team,
        round,
    ]);

function stableRoundId(teamId: string, key: string) {
    const timestamp = teamId.slice("team_".length, "team_".length + 19);
    const hash = createHash("sha256").update(JSON.stringify([teamId, key])).digest("hex");
    return `round_${timestamp}_${hash.slice(0, 12)}`;
}

// Repair missing links as well as populating new members/rounds. Existing roles are never replaced.
export async function doEnsureRoundUsers(teamId: string, futureOnly = false, roundId?: string) {
    const relations = [];
    for await (const row of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${teamId}` },
    }))
        relations.push(row);
    const members = relations.filter(
        (r) => r.rowKey.startsWith("user_") && isTeamMember(r),
    );
    for (const round of relations.filter((r) => r.rowKey.startsWith("round_"))) {
        if (roundId && round.rowKey !== roundId) continue;
        if (futureOnly && (await client.getEntity("round", round.rowKey)).state === "complete") continue;
        for (const user of members) {
            let existing;
            try {
                existing = await client.getEntity(round.rowKey, user.rowKey);
            } catch (error: any) {
                if (error.statusCode !== 404) throw error;
            }
            // The forward role is authoritative if a prior sequential mirror write was interrupted.
            let inverse;
            try {
                inverse = await client.getEntity(user.rowKey, round.rowKey);
            } catch (error: any) {
                if (error.statusCode !== 404) throw error;
            }
            if (!existing || !inverse || inverse.role !== existing.role)
                await doUpsertRelation(round.rowKey, user.rowKey, {
                    role: existing?.role ?? inverse?.role ?? "pending",
                });
        }
    }
}

export async function createManualRound(teamId: string, clubId: string, number: number) {
    const id = stableRoundId(teamId, `manual:${number}`);
    await doUpsertEntity("round", id, { name: `Round ${number}`, number, state: "pending" });
    await doUpsertRelation(teamId, id);
    await doUpsertRelation(id, clubId);
    return id;
}

export async function doCreateManualRounds(teamId: string, clubId: string, count: number) {
    const identity = { partitionKey: "team", rowKey: teamId };
    await client.updateEntity({ ...identity, state: "importing" }, "Merge");
    for (let number = 1; number <= count; number++) {
        await createManualRound(teamId, clubId, number);
    }
    await doEnsureRoundUsers(teamId);
    const team = await client.getEntity("team", teamId);
    const group = (await teamContext(teamId)).relations.find(row => row.rowKey.startsWith("group_"));
    if (group)
        await client.updateEntity({ partitionKey: "group", rowKey: group.rowKey, name: team.name }, "Merge");
    await client.updateEntity({ ...identity, state: "active" }, "Merge");
    await doGuidsToPrivate(clubId);
    return { created: count, updated: 0, rounds: count };
}

// Preserve unrelated relationship attributes while updating the derived outcome and home flag.
function relationAttributes(
    old: Record<string, any> | undefined,
    result: string | undefined,
    isHome: boolean | undefined,
) {
    const {
        partitionKey,
        rowKey,
        timestamp,
        etag,
        result: previousResult,
        is_home: previousIsHome,
        home_away: legacyDirection,
        ...attributes
    } = old ?? {};
    return {
        ...attributes,
        ...(result === undefined ? {} : { result }),
        ...(isHome === undefined ? {} : { is_home: isHome }),
    };
}

function relationChanged(
    old: Record<string, any> | undefined,
    next: Record<string, any>,
): boolean {
    const { partitionKey, rowKey, timestamp, etag, ...attributes } = old ?? {};
    return (
        Object.keys(attributes).length !== Object.keys(next).length ||
        Object.entries(next).some(([key, value]) => attributes[key] !== value)
    );
}

// Fetch/parse before any writes; callers may prefetch for activation. No notifications or scheduling here.
export async function doSyncTeam(
    teamId: string,
    snapshot?: CompetitionSnapshot,
) {
    const graph = await teamContext(teamId);
    const team = graph.team;
    if (team.state !== "active" && team.state !== "importing")
        throw Error("Only an active team can be synchronised");
    const mapping = teamMapping(team);
    const source =
        snapshot ?? (await providerFor(mapping.provider).snapshot(mapping));
    const existing = new Map<string, Record<string, any>>();
    // Ownership lives in the mirrored graph. Read either direction so an interrupted
    // mirror write can be repaired without changing a round's identity.
    const roundIds = new Set<string>();
    const roundRelations = new Map<string, Record<string, any>>();
    for await (const relation of client.listEntities({
        queryOptions: { filter: odata`PartitionKey eq ${teamId}` },
    })) {
        if (relation.rowKey.startsWith("round_")) {
            roundIds.add(relation.rowKey);
            roundRelations.set(relation.rowKey, relation);
        }
    }
    for await (const relation of client.listEntities({
        queryOptions: { filter: odata`RowKey eq ${teamId}` },
    })) {
        if (
            relation.rowKey === teamId &&
            relation.partitionKey.startsWith("round_")
        ) {
            roundIds.add(relation.partitionKey);
            if (!roundRelations.has(relation.partitionKey))
                roundRelations.set(relation.partitionKey, relation);
        }
    }
    // Migration only: recover legacy rounds whose old team_id was saved before their
    // first relation write. Never let that deprecated attribute override graph ownership.
    for await (const legacy of client.listEntities({
        queryOptions: {
            filter: odata`PartitionKey eq ${"round"} and team_id eq ${teamId}`,
        },
    })) {
        if (legacy.team_id !== teamId || roundIds.has(legacy.rowKey)) continue;
        let otherOwner = false;
        for await (const relation of client.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${legacy.rowKey}` },
        })) {
            if (
                relation.rowKey.startsWith("team_") &&
                relation.rowKey !== teamId
            )
                otherOwner = true;
        }
        if (!otherOwner) roundIds.add(legacy.rowKey);
    }
    for (const id of roundIds) {
        const round = await client.getEntity("round", id);
        for await (const relation of client.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${id}` },
        })) {
            if (
                relation.rowKey.startsWith("team_") &&
                relation.rowKey !== teamId
            )
                throw Error("A round cannot belong to multiple teams");
        }
        if (
            typeof round.external_key !== "string" ||
            existing.has(round.external_key)
        )
            throw Error("Invalid or duplicate team round identity");
        existing.set(round.external_key, round);
    }
    // Validate the complete plan before the first write, including conflicts with saved rounds.
    if (
        !source.rounds.length ||
        new Set(source.rounds.map((r) => r.number)).size !==
            source.rounds.length
    )
        throw Error("Invalid competition round identities");
    for (const round of source.rounds) {
        if (
            !Number.isInteger(round.number) ||
            round.number < 1 ||
            !/^\d{4}-\d{2}-\d{2}$/.test(round.date) ||
            !round.opponent ||
            !["home", "away", ""].includes(round.home_away) ||
            !["scheduled", "completed", "bye", "washout", "postponed"].includes(
                round.status,
            )
        )
            throw Error("Invalid competition round");
    }
    const finalsDates = new Map<string, string>();
    for (const { name, date } of source.calendar) {
        if (
            (name === "Semi Final" || name === "Grand Final") &&
            /^\d{4}-\d{2}-\d{2}$/.test(date)
        )
            finalsDates.set(name, date);
    }
    const finals = new Map((source.finals ?? []).map((round) => [round.stage, round]));
    const rounds: TeamRoundImport[] = [
        ...source.rounds,
        ...Array.from(finalsDates, ([stage, date]) => finals.get(stage) ?? ({
            stage,
            date,
            opponent: "",
            home_away: "",
            venue: "",
            status: "scheduled",
        })),
    ];
    const keyOf = (round: TeamRoundImport) =>
        externalRoundKey(mapping, "stage" in round ? round.stage : round.number);
    for (const round of rounds) {
        const old = existing.get(keyOf(round));
        if (
            old && round.opponent &&
            round.opponent !== (old.ext_opponent ?? old.opponent) &&
            roundCondition(old, roundRelations.get(old.rowKey)?.result) ===
                "completed"
        )
            throw Error("A completed round has a conflicting fixture");
    }
    await migrateTeamRelations(graph);
    let created = 0,
        updated = 0;
    for (const round of rounds) {
        const external_key = keyOf(round);
        const old = existing.get(external_key);
        // A retry can reuse a finals round even if neither ownership link was written.
        const id = old?.rowKey ?? ("stage" in round
            ? stableRoundId(teamId, external_key)
            : doNewGuid("round"));
        const {
            entity: next,
            result,
            is_home,
        } = roundRecord(
            old ?? {},
            mapping.provider,
            external_key,
            round,
            old ? roundRelations.get(id) : undefined,
        );
        const relation = relationAttributes(
            roundRelations.get(id),
            result,
            is_home,
        );
        // Migrate outcome/home flag to both mirrors before removing legacy entity copies.
        if (old) await doUpsertRelation(teamId, id, relation);
        const previousAttributes = old
            ? Object.fromEntries(
                  Object.entries(old).filter(
                      ([key]) =>
                          ![
                              "partitionKey",
                              "rowKey",
                              "timestamp",
                              "etag",
                          ].includes(key),
                  ),
              )
            : {};
        if (
            !old ||
            Object.keys(previousAttributes).length !==
                Object.keys(next).length ||
            Object.entries(next).some(
                ([key, value]) => previousAttributes[key] !== value,
            )
        ) {
            if (!old && graph.clubId) await doUpsertRelation(id, graph.clubId);
            await doUpsertEntity("round", id, next);
            if (old) updated++;
            else created++;
        } else if (relationChanged(roundRelations.get(id), relation)) updated++;
        if (!old) await doUpsertRelation(teamId, id, relation);
    }
    // Retain rounds omitted from a later source response, but migrate their old
    // ownership attribute/name too. Their last known official fields stay intact.
    const importedKeys = new Set(rounds.map(keyOf));
    for (const [key, old] of existing) {
        if (importedKeys.has(key)) continue;
        const rowKey = old.rowKey;
        const {
            entity: next,
            result,
            is_home,
        } = roundRecord(
            old,
            mapping.provider,
            key,
            undefined,
            roundRelations.get(rowKey),
        );
        const relation = relationAttributes(
            roundRelations.get(rowKey),
            result,
            is_home,
        );
        await doUpsertRelation(teamId, rowKey, relation);
        const previousAttributes = Object.fromEntries(
            Object.entries(old).filter(
                ([key]) =>
                    !["partitionKey", "rowKey", "timestamp", "etag"].includes(
                        key,
                    ),
            ),
        );
        if (
            Object.keys(previousAttributes).length !==
                Object.keys(next).length ||
            Object.entries(next).some(
                ([key, value]) => previousAttributes[key] !== value,
            )
        ) {
            await doUpsertEntity("round", rowKey, next);
            updated++;
        } else if (relationChanged(roundRelations.get(rowKey), relation))
            updated++;
    }
    const group = graph.relations.find(row => row.rowKey.startsWith("group_"));
    await doEnsureRoundUsers(teamId, team.state !== "importing" && !!group);
    const name = source.teamName ?? team.name;
    if (group && (await client.getEntity("group", group.rowKey)).name !== name) {
        await client.updateEntity({
            partitionKey: "group", rowKey: group.rowKey, name
        }, "Merge");
    }
    const attributes = teamAttributes(team);
    const standing = source.standings.find((s) => s.name === name);
    await doUpsertEntity("team", teamId, {
        ...attributes,
        name,
        ext_name: name,
        state: "active",
        ext_standings: JSON.stringify(source.standings),
        ext_calendar: JSON.stringify(source.calendar),
        ...(standing
            ? {
                  ext_rank: standing.rank,
                  ext_wins: standing.wins,
                  ext_points: standing.points,
                  ext_percentage: standing.percentage,
              }
            : {}),
        last_synced: new Date().toISOString(),
    });
    await doGuidsToPrivate();
    return { created, updated, rounds: rounds.length };
}
