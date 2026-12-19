import type { HttpRequest } from "@azure/functions";
import type { TableClient } from "@azure/data-tables";
import { doClubForOrigin } from "./doClubForOrigin";
import { findOwningClub } from "./findOwningClub";
import { isSystemAdmin } from "./requestScope";

export async function requestClub(request: HttpRequest, client: TableClient, parentId?: string, explicitId?: unknown) {
    const origin = request.headers.get("origin");
    if (origin !== null) return doClubForOrigin(origin);
    if (parentId) {
        const clubId = await findOwningClub(client, parentId);
        return clubId ? { clubId } : null;
    }
    if (!isSystemAdmin() || typeof explicitId !== "string" || !/^club_[A-Za-z0-9_-]+$/.test(explicitId)) return null;
    try {
        const club = await client.getEntity("club", explicitId);
        return club.state === "archived" ? null : { clubId: explicitId };
    } catch (error: any) {
        if (error?.statusCode === 404) return null;
        throw error;
    }
}
