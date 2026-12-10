import { createHash } from "node:crypto";

const calendarDayMs = 24 * 60 * 60 * 1000;
export const leagueRoundMs = 21 * calendarDayMs;
export type LeaguePlayer = { id: string; division: number; previous?: string };
export type Partners = [LeaguePlayer, LeaguePlayer];

export function leagueIdFor(type: string, season: string, key: string) {
    const suffix = createHash("sha256").update(`${season}:${key}`).digest("hex").slice(0, 12);
    return `${type}_${season.split("_").slice(1, 3).join("_")}_${suffix}`;
}

export function entrantBracket(division: unknown) {
    return typeof division === "number" && Number.isSafeInteger(division) && division > 0 ? division : 1;
}

function shuffledPlayers(players: LeaguePlayer[], seed: string) {
    const shuffledKey = (id: string) => createHash("sha256").update(`${seed}:${id}`).digest("hex");
    return players.map(player => ({ player, key: shuffledKey(player.id) }))
        .sort((a, b) => a.player.division - b.player.division || a.key.localeCompare(b.key))
        .map(({ player }) => player);
}

function pairPlayers(group: LeaguePlayer[]): Partners[] {
    const pairs: Partners[] = [];
    while (group.length) {
        const first = group.shift()!;
        const partner = group.findIndex(player => player.id !== first.previous);
        pairs.push([first, group.splice(Math.max(0, partner), 1)[0]]);
    }
    const last = pairs.at(-1)!;
    if (last[0].previous === last[1].id) {
        const swap = pairs.find(pair => pair !== last &&
            pair[0].previous !== last[1].id && last[0].previous !== pair[1].id);
        if (swap) [swap[1], last[1]] = [last[1], swap[1]];
    }
    return pairs;
}

export function assignedBrackets(players: LeaguePlayer[]) {
    const brackets = new Map<number, LeaguePlayer[]>();
    for (const player of players) {
        const group = brackets.get(player.division) ?? [];
        group.push(player);
        brackets.set(player.division, group);
    }
    return [...brackets].sort(([first], [second]) => first - second);
}

export function drawAssignedBrackets(players: LeaguePlayer[], seed: string) {
    return assignedBrackets(shuffledPlayers(players, seed))
        .map(([division, group]) => ({ division, pairs: pairPlayers(group) }));
}

// Preserve the original pairing for draws that were already in progress.
export function drawDivisions(players: LeaguePlayer[], seed: string, small = true): Partners[][] {
    const sorted = shuffledPlayers(players, seed);
    const divisions: Partners[][] = [];
    for (let offset = 0; offset < sorted.length;) {
        const remaining = (sorted.length - offset) / 2;
        const divisionCount = Math.ceil(remaining / 4);
        const count = small ? Math.ceil(remaining / divisionCount)
            : remaining <= 7 ? remaining : remaining < 12 ? remaining - 4 : 4;
        const group = sorted.slice(offset, offset + count * 2);
        offset += group.length;
        divisions.push(pairPlayers(group));
    }
    return divisions;
}

export function leagueRounds<T>(teams: T[]): [T, T][][] {
    const rotation = [...teams, ...(teams.length % 2 ? [undefined] : [])];
    return Array.from({ length: rotation.length - 1 }, () => {
        const fixtures: [T, T][] = [];
        for (let i = 0; i < rotation.length / 2; i++) {
            const a = rotation[i], b = rotation[rotation.length - 1 - i];
            if (a !== undefined && b !== undefined) fixtures.push([a, b]);
        }
        rotation.splice(1, 0, rotation.pop());
        return fixtures;
    });
}

const localClock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23"
});
const releaseHour = 7;

function localDay(now: number) {
    const parts = Object.fromEntries(localClock.formatToParts(now).map(part => [part.type, Number(part.value)]));
    return { day: Date.UTC(parts.year, parts.month - 1, parts.day), hour: parts.hour };
}

export function leagueBoundaryReached(startedAt: number, rounds: number, now: number) {
    if (now < startedAt) return false;
    const { day, hour } = localDay(now);
    const boundary = localDay(startedAt).day + rounds * leagueRoundMs;
    return day > boundary || (day === boundary && hour >= releaseHour);
}

export function leagueMatchWindow(season: Record<string, unknown>, match: Record<string, unknown>, now: number) {
    if (typeof season.start_at === "number" && season.closes_at === undefined) {
        const round = Number(match.round);
        return {
            opened: leagueBoundaryReached(season.start_at, round - 1, now),
            closed: leagueBoundaryReached(season.start_at, round, now)
        };
    }
    const release = Number(match.release_at);
    return { opened: now >= release, closed: now >= release + leagueRoundMs };
}

export function leagueSeasonClosed(season: Record<string, unknown>, now: number) {
    return typeof season.start_at === "number" && season.closes_at === undefined
        ? leagueBoundaryReached(season.start_at, Number(season.round_count), now)
        : now >= Number(season.closes_at);
}
