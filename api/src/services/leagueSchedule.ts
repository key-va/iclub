import { createHash } from "node:crypto";

export const leagueRoundMs = 21 * 24 * 60 * 60 * 1000;
export type LeaguePlayer = { id: string; division: number; previous?: string };
export type Partners = [LeaguePlayer, LeaguePlayer];

export function leagueIdFor(type: string, season: string, key: string) {
    const suffix = createHash("sha256").update(`${season}:${key}`).digest("hex").slice(0, 12);
    return `${type}_${season.split("_").slice(1, 3).join("_")}_${suffix}`;
}

export function drawDivisions(players: LeaguePlayer[], seed: string): Partners[][] {
    const shuffledKey = (id: string) => createHash("sha256").update(`${seed}:${id}`).digest("hex");
    const sorted = players.map(player => ({ player, key: shuffledKey(player.id) }))
        .sort((a, b) => a.player.division - b.player.division || a.key.localeCompare(b.key))
        .map(({ player }) => player);
    const divisions: Partners[][] = [];
    for (let offset = 0; offset < sorted.length;) {
        const remaining = (sorted.length - offset) / 2;
        const count = remaining <= 7 ? remaining : remaining < 12 ? remaining - 4 : 4;
        const group = sorted.slice(offset, offset + count * 2);
        offset += group.length;
        const pairs: Partners[] = [];
        while (group.length) {
            const first = group.shift()!;
            const partner = group.findIndex(player => player.id !== first.previous);
            pairs.push([first, group.splice(Math.max(0, partner), 1)[0]]);
        }
        // An otherwise unavoidable final repeat can often be resolved by swapping partners.
        const last = pairs.at(-1)!;
        if (last[0].previous === last[1].id) {
            const swap = pairs.find(pair => pair !== last &&
                pair[0].previous !== last[1].id && last[0].previous !== pair[1].id);
            if (swap) [swap[1], last[1]] = [last[1], swap[1]];
        }
        divisions.push(pairs);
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
