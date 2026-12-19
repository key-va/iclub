import { odata, type TableClient } from "@azure/data-tables";

const parentTypes: Record<string, string[]> = {
    booking: [],
    ladder: [],
    league: [],
    season: ["league"],
    comp: [],
    team: [],
    group: [],
    round: ["team", "comp", "season"],
    message: ["match", "round", "group"],
    match: ["league", "ladder", "comp", "team", "round"],
};

export async function findOwningClub(client: TableClient, entityId: string): Promise<string | undefined> {
    if (entityId.startsWith("club_")) return entityId;
    const pending = new Set([entityId]);
    const clubs = new Set<string>();
    for (const id of pending) {
        const parents = parentTypes[id.split("_")[0]];
        if (!parents) continue;
        const direct = new Set<string>();
        const indirect: string[] = [];
        for await (const row of client.listEntities({
            queryOptions: { filter: odata`PartitionKey eq ${id}`, select: ["RowKey"] }
        })) {
            if (row.rowKey?.startsWith("club_")) direct.add(row.rowKey);
            else if (row.rowKey && parents.includes(row.rowKey.split("_")[0])) indirect.push(row.rowKey);
        }
        if (direct.size > 1) return;
        if (direct.size) for (const club of direct) clubs.add(club);
        else for (const parent of indirect) pending.add(parent);
    }
    return clubs.size === 1 ? [...clubs][0] : undefined;
}
