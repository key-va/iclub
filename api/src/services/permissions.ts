type Row = Record<string, unknown> | undefined;

export function isArchived(row: Row): boolean {
    return row?.state === "archived";
}

function current(row: Row): boolean {
    return !!row && !isArchived(row) && row.state !== "left" && row.state !== "retired";
}

// Only callers that already support legacy role strings should opt in.
export function isAdmin(row: Row, legacy = false): boolean {
    return current(row) && (row.is_admin === true ||
        (legacy && row.is_admin === undefined && row.role === "is_admin"));
}

export function isMember(row: Row): boolean {
    return current(row) && (isAdmin(row, true) || row.is_member === true ||
        (row.is_member === undefined && row.role === "is_member"));
}

export function isParticipant(row: Row): boolean {
    return current(row) && row.is_participant === true;
}

export function archivedResponse(type: string) {
    const name = type === "comp" ? "competition" : type;
    return { status: 409, jsonBody: {
        success: false, subject: "ARCHIVED", message: `This ${name} has been archived`
    } };
}

// Fill only generic failures. Preserve specific error codes and navigation IDs.
export function applyPermissionSubject(result: unknown) {
    const response = result as { status?: number; jsonBody?: { success?: boolean; subject?: string } };
    const body = response?.jsonBody;
    if (body?.success !== false || body.subject) return;
    if (response.status === 403) body.subject = "FORBIDDEN";
    if (response.status === 404) body.subject = "NOT_FOUND";
}
