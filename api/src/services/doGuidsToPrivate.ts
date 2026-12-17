import { readRecovery, withoutRecovery } from "./recovery";
import { captureSnapshot } from "./subjectRows";
import { DefaultAzureCredential } from "@azure/identity";
import { TableClient } from "@azure/data-tables";
import { BlobServiceClient } from "@azure/storage-blob";

import { resourceName, resourceSuffix } from "../stores/resourceNames";

const storageAccount = resourceName(resourceSuffix.storageAccount);

const credential = new DefaultAzureCredential();

const tableClient = new TableClient(
    `https://${storageAccount}.table.core.windows.net`,
    "guids",
    credential
);

const blobServiceClient = new BlobServiceClient(
    `https://${storageAccount}.blob.core.windows.net`,
    credential
);

export interface GraphRow {
    pk: string;
    rk: string;
    [key: string]: unknown;
}

const ownedTypes = new Set(["ladder", "comp", "team", "group", "league"]);
const dependencies: Record<string, ReadonlySet<string>> = {
    league: new Set(["user", "season", "match"]),
    season: new Set(["user", "pair", "round"]),
    ladder: new Set(["user", "pair", "match", "message"]),
    comp: new Set(["user", "pair", "round", "match", "message"]),
    team: new Set(["user", "round", "match", "message"]),
    group: new Set(["user", "message", "team"]),
    round: new Set(["user", "pair", "match", "message"]),
    match: new Set(["user", "pair", "message"]),
    pair: new Set(["user"]),
    message: new Set(["user"])
};

export function clubSnapshots(rows: GraphRow[]): Map<string, GraphRow[]> {
    const entities = new Map<string, GraphRow>();
    const links = new Map<string, GraphRow[]>();
    for (const row of rows) {
        if (!row.pk.includes("_")) {
            entities.set(row.rk, row);
        } else {
            const outgoing = links.get(row.pk) ?? [];
            outgoing.push(row);
            links.set(row.pk, outgoing);
        }
    }

    const sharedBots = [...entities.values()].filter(row => row.pk === "bot").map(row => row.rk);
    const snapshots = new Map<string, GraphRow[]>();
    for (const club of entities.values()) {
        if (club.pk !== "club") continue;
        const included = new Set([club.rk, ...sharedBots]);
        // A rejection can lose both ownership links before the final archive write.
        for (const row of entities.values()) {
            if (ownedTypes.has(row.pk) && row.state === "rejected" && row.rejection_club === club.rk)
                included.add(row.rk);
        }
        for (const id of included) {
            const type = entities.get(id)!.pk;
            for (const link of links.get(id) ?? []) {
                const target = entities.get(link.rk);
                if (!target) continue;
                if (type === "club"
                    ? target.pk === "user" || ownedTypes.has(target.pk)
                    : dependencies[type]?.has(target.pk)) {
                    included.add(target.rk);
                }
            }
        }

        // Profiles and shared bots are leaves in discovery. Include only relations between
        // entities that independently belong in this snapshot.
        const snapshot = [];
        for (const id of included) {
            snapshot.push(entities.get(id)!);
            for (const link of links.get(id) ?? [])
                if (included.has(link.rk)) snapshot.push(link);
        }
        snapshots.set(club.rk, snapshot);
    }
    return snapshots;
}

export async function doGuidsToPrivate(onlyClubId?: string): Promise<number> {

    const rows: GraphRow[] = [];

    for await (const entity of tableClient.listEntities()) {

        const {
            partitionKey,
            rowKey,
            timestamp,
            etag,
            operation_guard, operation_until, operational_until, team_request_until,
            ...attributes
        } = entity;

        if (!partitionKey || !rowKey) continue;
        const properties = withoutRecovery(attributes);
        if (properties.state === "rejected") {
            const club = attributes.rejection_club ?? (await readRecovery("creation_rejection", rowKey))?.rejection_club;
            if (club) properties.rejection_club = club;
        }
        rows.push({
            pk: partitionKey,
            rk: rowKey,
            ...properties,
            // Keep the reject control available if request cleanup needs a retry.
            ...(["rejecting", "withdrawing"].includes(String(properties.state)) ? { state: "pending" } : {}),
            ...(timestamp ? { ts: timestamp } : {}),
            ...(etag ? { et: etag } : {})
        });
    }

    const container = blobServiceClient.getContainerClient("private");
    let exported = 0;
    for (const [clubId, snapshot] of clubSnapshots(rows)) {
        if (onlyClubId && clubId !== onlyClubId) continue;
        await container.getBlockBlobClient(`${clubId}.json`).uploadData(
            Buffer.from(JSON.stringify(snapshot), "utf8"),
            { blobHTTPHeaders: { blobContentType: "application/json" } }
        );
        captureSnapshot(snapshot);
        exported += snapshot.length;
    }
    return exported;
}

export async function publishedSnapshot(origin: string): Promise<GraphRow[]> {
    const { doClubForOrigin } = await import("./doClubForOrigin");
    const club = await doClubForOrigin(origin);
    if (!club) return [];
    const blob = blobServiceClient.getContainerClient("private").getBlockBlobClient(`${club.clubId}.json`);
    return JSON.parse((await blob.downloadToBuffer()).toString("utf8"));
}
