import { FinalsRound, OfficialRound, TeamMapping } from "./competitionProvider";

// Stored graph contract: ext_* is imported data/source mapping; name, state,
// external_key are the app's normalized interpretation. A team's result and
// is_home belong to the mirrored team-round relationship, never the round entity.
const mappingFields = {
    provider: "provider",
    association: "association",
    competition: "competition",
    section: "section",
    external_team: "team",
    season: "season",
};
const teamFields = {
    ...mappingFields,
    name: "name",
    competition_name: "competition_name",
    section_name: "section_name",
    standings: "standings",
    calendar: "calendar",
    rank: "rank",
    wins: "wins",
    points: "points",
    percentage: "percentage",
};
const venueDetailFields = ["venue_address", "venue_latitude", "venue_longitude", "court_type"];
const roundFields = [
    "number",
    "date",
    "opponent",
    "venue",
    ...venueDetailFields,
    "points_for",
    "points_against",
    "sets_for",
    "sets_against",
    "games_for",
    "games_against",
];
function attributes(row: Record<string, any>, legacy: string[]) {
    return Object.fromEntries(
        Object.entries(row).filter(
            ([key]) =>
                ![
                    "partitionKey",
                    "rowKey",
                    "timestamp",
                    "etag",
                    ...legacy,
                ].includes(key),
        ),
    );
}
export function teamMapping(team: Record<string, any>): TeamMapping {
    const values = Object.fromEntries(
        Object.entries(mappingFields).map(([key, external]) => [
            key,
            team[`ext_${external}`] ?? team[key],
        ]),
    );
    if (
        Object.values(values).some(
            (value) => typeof value !== "string" || !value,
        )
    )
        throw Error("Team external mapping is incomplete");
    return values as unknown as TeamMapping;
}
export function teamExternalFields(source: Record<string, any>) {
    return Object.fromEntries(
        Object.entries(teamFields)
            .filter(([key]) => source[key] !== undefined)
            .map(([key, external]) => [`ext_${external}`, source[key]]),
    );
}
export function teamAttributes(row: Record<string, any>) {
    // Preserve app-owned display/lifecycle fields and the in-entity operational guard.
    const next = attributes(row, [
        ...Object.keys(teamFields).filter((key) => key !== "name"),
        "club_id",
        "requested_by",
        "operation_until",
        "operational_until",
    ]);
    for (const [key, external] of Object.entries(teamFields)) {
        if (next[`ext_${external}`] === undefined && row[key] !== undefined)
            next[`ext_${external}`] = row[key];
    }
    if (
        next.operation_guard === undefined &&
        (row.operation_until !== undefined ||
            row.operational_until !== undefined)
    )
        next.operation_guard = row.operation_until ?? row.operational_until;
    next.external_key = externalTeamKey(teamMapping(row));
    return next;
}
export function externalTeamKey(mapping: TeamMapping): string {
    return JSON.stringify([
        mapping.provider,
        mapping.association,
        mapping.season,
        mapping.section,
        mapping.external_team,
    ]);
}
export function roundCondition(
    row: Record<string, any>,
    relationshipResult?: unknown,
): string {
    const result = relationshipResult ?? row.result; // entity fallback only for migration
    if (row.state === undefined) return String(row.status ?? "scheduled"); // legacy dataset
    if (result === "bye" || result === "washout") return String(result);
    if (row.state === "complete") return "completed";
    if (row.state === "eliminated") return "eliminated";
    return /postpon/i.test(String(row.ext_status ?? ""))
        ? "postponed"
        : "scheduled";
}
export type TeamRoundImport = OfficialRound | FinalsRound;

export function roundRecord(
    old: Record<string, any>,
    provider: string,
    externalKey: string,
    incoming?: TeamRoundImport,
    relationship?: Record<string, any>,
) {
    const relationshipResult = relationship?.result;
    const next = attributes(old, [
        ...roundFields,
        "provider",
        "status",
        "external_match",
        "team_id",
        "result",
        "home_away",
        "is_home",
    ]);
    const calendarOnly = incoming && "stage" in incoming && !incoming.opponent;
    const venueChanged = !calendarOnly && incoming?.venue !== undefined &&
        incoming.venue !== (old.ext_venue ?? old.venue);
    if (venueChanged) {
        for (const key of venueDetailFields)
            delete next[`ext_${key}`];
    }
    for (const key of roundFields) {
        const staleVenueDetail = venueChanged && venueDetailFields.includes(key);
        if (!staleVenueDetail && next[`ext_${key}`] === undefined && old[key] !== undefined)
            next[`ext_${key}`] = old[key];
        if (incoming?.[key] !== undefined && (!calendarOnly || key === "date"))
            next[`ext_${key}`] = incoming[key];
    }
    if (next.ext_match === undefined && old.external_match !== undefined)
        next.ext_match = old.external_match;
    if (incoming?.external_match !== undefined)
        next.ext_match = incoming.external_match;
    const previous = roundCondition(old, relationshipResult);
    const preserveResult =
        (incoming?.status === "scheduled" &&
            (["completed", "washout", "postponed"].includes(previous) ||
                (calendarOnly && previous === "eliminated"))) ||
        (incoming?.status === "eliminated" && previous === "completed");
    const condition = incoming && !preserveResult ? incoming.status : previous;
    // Only literal source labels belong in ext_status; never store synthetic
    // 'scheduled'/'completed' strings there. An empty source label removes it.
    if (incoming?.source_status !== undefined && !preserveResult) {
        if (incoming.source_status) next.ext_status = incoming.source_status;
        else delete next.ext_status;
    }
    if (incoming?.result && !preserveResult) {
        for (const key of ["points", "sets", "games"]) {
            delete next[`ext_${key}_for`];
            delete next[`ext_${key}_against`];
        }
        delete next.ext_match;
    }
    next.ext_provider = provider;
    next.external_key = externalKey; // generated stable app key, not a source ID
    const direction =
        (calendarOnly ? undefined : incoming?.home_away) ?? relationship?.home_away ?? old.home_away;
    let is_home: boolean | undefined;
    if (condition === "bye") is_home = false;
    else {
        if ((!incoming || calendarOnly) && typeof relationship?.is_home === "boolean")
            is_home = relationship.is_home;
        else if (direction === "home") is_home = true;
        else if (direction === "away") is_home = false;
        else if (!incoming && typeof old.is_home === "boolean")
            is_home = old.is_home;
    }
    next.state = ["completed", "bye", "washout"].includes(condition)
        ? "complete"
        : condition === "eliminated" ? "eliminated" : "pending";
    let result: string | undefined;
    if (condition === "bye" || condition === "washout") result = condition;
    else if (condition === "completed" && incoming?.result && !preserveResult) result = incoming.result;
    else if (
        condition === "completed" &&
        typeof next.ext_points_for === "number" &&
        typeof next.ext_points_against === "number"
    ) {
        result =
            next.ext_points_for === next.ext_points_against
                ? "draw"
                : next.ext_points_for > next.ext_points_against
                  ? "winner"
                  : "loser";
    } else if (
        condition === "completed" &&
        ["winner", "loser", "draw", "unscored", "missing_result"].includes(
            String(relationshipResult ?? old.result),
        )
    ) {
        result = String(relationshipResult ?? old.result);
    }
    if (incoming && "stage" in incoming) next.ext_stage = incoming.stage;
    const roundName = next.ext_stage ?? `Round ${next.ext_number}`;
    next.name = next.ext_stage && (!next.ext_opponent || condition === "eliminated")
        ? roundName
        : `${roundName} vs ${next.ext_opponent ?? ""}`;
    return { entity: next, result, is_home };
}
