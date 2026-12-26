import { matchStateStart } from "./doFindDueMatches";
import { isSystemAdmin } from "./requestScope";
import { isAdmin, isArchived, archivedResponse } from "./permissions";
import type { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { client, get, relations, reply, runTeamOperation, teamRequest } from "./teamActions";
import { findOwningClub } from "./findOwningClub";
import type { VenueCourt } from "./playTennisBooking";

type Session = VenueCourt["Days"][number]["Sessions"][number];
type Match = NonNullable<Awaited<ReturnType<typeof get>>>;

export function isSlotAvailable(sessions: Session[], start: number) {
    const end = start + 90;
    const overlapping = sessions.filter(session => session.StartTime < end && session.EndTime > start);
    if (overlapping.some(session => session.Category !== 0)) return false;
    let covered = start;
    for (const session of overlapping.sort((a, b) => a.StartTime - b.StartTime)) {
        if (session.StartTime > covered) break;
        covered = Math.max(covered, session.EndTime);
    }
    return covered >= end;
}

type CourtMatchContext = {
    id: string; callerId: string; match: Match; clubId: string; venue: string; ownerId?: string; data: Record<string, unknown>;
};

export async function withCourtMatch(
    request: HttpRequest, context: InvocationContext,
    action: (input: CourtMatchContext) => Promise<HttpResponseInit>,
    allowAdminCancellation = false
) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const id = request.params.match_id;
    if (!id?.startsWith("match_")) return reply(400, "Select a match");
    return runTeamOperation(context, async () => {
        const match = await get("match", id);
        if (!match) return reply(404, "Match not found");
        const links = await relations(id);
        const owner = links.find(row => /^(ladder|comp|league)_/.test(row.rowKey));
        const player = links.some(row => row.rowKey === input.caller_id &&
            ["challenger", "defender", "participant", "competitor"].includes(String(row.role)));
        const admin = allowAdminCancellation && (isSystemAdmin() || owner && isAdmin(await get(owner.rowKey, input.caller_id)));
        if (!player && !admin) return reply(403, "Only participating users can search and book courts");
        if (owner) {
            const type = owner.rowKey.split("_")[0];
            if (isArchived(await get(type, owner.rowKey, true))) return archivedResponse(type);
        }
        const clubId = await findOwningClub(client, id);
        const club = clubId ? await get("club", clubId) : undefined;
        const venue = club?.play_tennis_venue;
        if (!clubId || typeof venue !== "string" || !/^[a-z\d-]+$/i.test(venue))
            return reply(409, "Court bookings are unavailable for this club");

        return action({ id, callerId: input.caller_id, match, clubId, venue, ownerId: owner?.rowKey, data: input.data });
    });
}

export function withMatchCourt(
    request: HttpRequest, context: InvocationContext,
    action: (input: CourtMatchContext & { date: string; starts: number[] }) => Promise<HttpResponseInit>
) {
    return withCourtMatch(request, context, async (input) => {
        const { match, ownerId } = input;
        if (match.state !== "pending" && match.state !== "active")
            return reply(409, "Court availability can only be checked for pending or active matches");
        const date = input.data.date;
        const parsedDate = typeof date === "string" ? Date.parse(date) : NaN;
        if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            !Number.isFinite(parsedDate) || new Date(parsedDate).toISOString().slice(0, 10) !== date)
            return reply(400, "Choose a valid date");

        const clock = new Intl.DateTimeFormat("sv-SE", {
            timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit",
            hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        });
        const now = Date.now();
        const [today, localTime] = clock.format(now).split(" ");
        const [hour, minute] = localTime.split(":").map(Number);
        const ladder = ownerId?.startsWith("ladder_") ? await get("ladder", ownerId) : undefined;
        const playPeriod = Number(ladder?.play_period ?? 9);
        const accepted = matchStateStart(match);
        const deadline = match.state === "active" && ladder && Number.isFinite(accepted) ? accepted + playPeriod * 86_400_000 : undefined;
        const [lastDay, lastTime] = deadline === undefined ? [] : clock.format(deadline).split(" ");
        if (date < today || (lastDay ? date > lastDay : parsedDate - Date.parse(today) > playPeriod * 86_400_000))
            return reply(400, "The date is outside the match booking window");

        const [endHour, endMinute] = lastTime?.split(":").map(Number) ?? [];
        const starts = Array.from({ length: 24 }, (_, index) => 510 + index * 30)
            .filter(start => (date !== today || start > hour * 60 + minute) &&
                (date !== lastDay || start + 90 <= endHour * 60 + endMinute));
        return action({ ...input, date, starts });
    });
}

export async function playTennisCourts(venue: string, date: string) {
    const url = new URL(`https://play.tennis.com.au/v0/VenueBooking/${venue}/GetVenueSessions`);
    url.search = new URLSearchParams({ resourceID: "", startDate: date, endDate: date, roleId: "" }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!response.ok) throw new Error("Play Tennis availability is unavailable");
    const schedule = await response.json() as { Resources: VenueCourt[] };
    return schedule.Resources.filter(court => !/^kids\s+court\b/i.test(court.Name.trim()));
}

export function courtOption(venue: string, date: string, start: number, id: string, name: string, sessionId: string) {
    const url = new URL(`https://play.tennis.com.au/court-hire/${venue}/Booking/Book`);
    url.search = new URLSearchParams({
        ResourceID: id, Date: date, SessionID: sessionId,
        StartTime: String(start), EndTime: String(start + 90), Confirm: "true", source: "ncb"
    }).toString();
    return { court_id: id, court_name: name, start, booking_url: url.href };
}
