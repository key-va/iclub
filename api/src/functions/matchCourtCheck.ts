import { app, HttpRequest, InvocationContext } from "@azure/functions";
import { client, get, relations, reply, runTeamOperation, teamRequest } from "../services/teamActions";
import { findOwningClub } from "../services/findOwningClub";

type Session = {
    Category: number;
    StartTime: number;
    EndTime: number;
};

function isSlotAvailable(sessions: Session[], start: number) {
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

export async function matchCourtCheck(request: HttpRequest, context: InvocationContext) {
    const input = await teamRequest(request, context);
    if ("status" in input) return input;
    const id = request.params.match_id;
    const date = input.data.date;
    const parsedDate = typeof date === "string" ? Date.parse(date) : NaN;
    if (!id?.startsWith("match_") || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(parsedDate) || new Date(parsedDate).toISOString().slice(0, 10) !== date)
        return reply(400, "A match and a valid date are required");

    return runTeamOperation(context, async () => {
        const match = await get("match", id);
        if (!match) return reply(404, "Match not found");
        if (match.state !== "pending" && match.state !== "active")
            return reply(409, "Only pending and active matches can check courts");
        const links = await relations(id);
        const owner = links.find(row => /^(ladder|comp|league)_/.test(row.rowKey));
        const player = links.some(row => row.rowKey === input.caller_id &&
            ["challenger", "defender", "participant", "competitor"].includes(String(row.role)));
        const admin = owner && (await get(owner.rowKey, input.caller_id))?.is_admin === true;
        if (!player && !admin) return reply(403, "Only match players and activity admins can check courts");
        const clubId = await findOwningClub(client, id);
        const club = clubId ? await get("club", clubId) : undefined;
        const venue = club?.play_tennis_venue;
        if (typeof venue !== "string" || !/^[a-z\d-]+$/i.test(venue))
            return reply(409, "Court bookings are unavailable for this club");

        const clock = new Intl.DateTimeFormat("sv-SE", {
            timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit",
            hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        });
        const now = Date.now();
        const [today, localTime] = clock.format(now).split(" ");
        const [hour, minute] = localTime.split(":").map(Number);
        const ladder = owner?.rowKey.startsWith("ladder_") ? await get("ladder", owner.rowKey) : undefined;
        const playPeriod = Number(ladder?.play_period ?? 9);
        const accepted = new Date(String(match.timestamp)).getTime();
        const deadline = match.state === "active" && ladder && Number.isFinite(accepted) ? accepted + playPeriod * 86_400_000 : undefined;
        const [lastDay, lastTime] = deadline === undefined ? [] : clock.format(deadline).split(" ");
        if (date < today || (lastDay ? date > lastDay : parsedDate - Date.parse(today) > playPeriod * 86_400_000))
            return reply(400, "Date is outside the match booking window");

        const url = new URL(`https://play.tennis.com.au/v0/VenueBooking/${venue}/GetVenueSessions`);
        url.search = new URLSearchParams({ resourceID: "", startDate: date, endDate: date, roleId: "" }).toString();
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (!response.ok) throw new Error(`Play Tennis returned ${response.status}`);
            const schedule = await response.json() as {
                Resources: { ID: string; Name: string; Days: { Date: string; Sessions: Session[] }[] }[];
            };
            const slots = [];
            for (let start = 480; start <= 1140; start += 60) {
                if (date === today && start <= hour * 60 + minute) continue;
                if (date === lastDay && lastTime) {
                    const [endHour, endMinute] = lastTime.split(":").map(Number);
                    if (start + 90 > endHour * 60 + endMinute) continue;
                }
                for (const court of schedule.Resources) {
                    if (/^kids\s+court\b/i.test(court.Name.trim())) continue;
                    const sessions = court.Days.find(day => day.Date.slice(0, 10) === date)?.Sessions;
                    if (sessions && isSlotAvailable(sessions, start)) slots.push({
                        court_id: court.ID, court_name: court.Name, start
                    });
                }
            }
            return reply(200, "Court schedule checked", { slots, booking_enabled: false });
        } catch (error) {
            context.warn("Play Tennis court schedule request failed", error);
            return reply(502, "Court availability could not be checked");
        }
    });
}

app.http("matchCourtCheck", {
    methods: ["POST"],
    route: "match/{match_id}/court/check",
    authLevel: "anonymous",
    handler: matchCourtCheck
});
