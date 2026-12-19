export const defaultMatchFormat = "super_set";
export const matchFormats = {
    single_set: { maxGames: 7, maxSets: 1 },
    super_set: { maxGames: 8, maxSets: 1 },
    best_of_three: { maxGames: 7, maxSets: 3 },
    fast_four: { maxGames: 4, maxSets: 3 },
};

export function isMatchFormat(format: unknown): format is keyof typeof matchFormats {
    return typeof format === "string" && Object.prototype.hasOwnProperty.call(matchFormats, format);
}

export function matchFormatRules(format: unknown) {
    return matchFormats[isMatchFormat(format) ? format : defaultMatchFormat];
}

export const setsWon = (a: number[], b: number[]) =>
    a.filter((games, i) => games > (b[i] ?? 0)).length;

export function isSingleSetResult(first: number[], second: number[]) {
    const winner = Math.max(first[0], second[0]);
    const loser = Math.min(first[0], second[0]);
    return first.length === 1 && second.length === 1 &&
        ((winner === 6 && loser <= 4) || (winner === 7 && (loser === 5 || loser === 6)));
}
