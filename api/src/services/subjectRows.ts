import { requestScope } from "./requestScope";
import type { InvocationContext } from "@azure/functions";
import type { GraphRow } from "./doGuidsToPrivate";

// A publication can build many club graphs. Keep only this request's origin.

export function captureSnapshot(snapshot: GraphRow[]) {
    const current = requestScope.getStore();
    if (!current) return;
    const club = snapshot[0];
    if (club?.pk === "club" && club.url && current.origin === `https://${club.url}`)
        current.snapshot = snapshot;
}

export function subjectRows(snapshot: GraphRow[], id: string): GraphRow[] {
    const type = id.split("_", 1)[0];
    const entity = snapshot.find(row => row.pk === type && row.rk === id);
    return entity ? [entity, ...snapshot.filter(row => row.pk === id)] : [];
}

export async function addSubjectRows(result: unknown, context: InvocationContext) {
    const current = requestScope.getStore();
    if (!current?.origin) return;
    const { origin } = current;
    const body = (result as { jsonBody?: { success?: boolean; subject?: string; data?: unknown } })?.jsonBody;
    const id = body?.subject;
    if (body?.success !== true || typeof id !== "string" || !/^[a-z]+_/.test(id)) return;

    try {
        // Idempotent successes may have skipped publication.
        let snapshot = current.snapshot;
        if (!snapshot) {
            const { publishedSnapshot } = await import("./doGuidsToPrivate");
            snapshot = await publishedSnapshot(origin);
        }
        const rows = subjectRows(snapshot, id);
        if (rows.length) body.data = rows;
    } catch {
        // An unavailable snapshot must not turn a committed write into a failed action.
        context.warn("Could not load subject rows", id);
    }
}
