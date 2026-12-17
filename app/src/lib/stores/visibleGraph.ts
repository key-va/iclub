type Row = { pk: string; rk: string; state?: unknown };
const transient = new Set(['rejecting', 'withdrawing', 'drawing', 'closing', 'importing', 'rejected']);
const children: Record<string, string[]> = {
	comp: ['round', 'match', 'pair'], season: ['round', 'pair'], team: ['round'], round: ['match']
};

// Hide both directions of an unfinished relationship, including a stale inverse.
// A partially built fixture may also be linked directly from the club.
export function visibleGraph<T extends Row>(rows: T[]): T[] {
	const hidden = new Set<string>();
	const links = new Set<string>();
	const owned = new Map<string, string[]>();
	for (const row of rows) {
		if (transient.has(String(row.state))) {
			if (row.pk.includes('_')) {
				links.add(row.pk + '|' + row.rk);
				links.add(row.rk + '|' + row.pk);
			} else hidden.add(row.rk);
		}
		if (!row.pk.includes('_')) continue;
		const types = children[row.pk.split('_', 1)[0]];
		if (types?.includes(row.rk.split('_', 1)[0])) {
			const ids = owned.get(row.pk) ?? [];
			ids.push(row.rk);
			owned.set(row.pk, ids);
		}
	}
	for (const id of hidden) for (const child of owned.get(id) ?? []) hidden.add(child);
	return rows.filter(row => !hidden.has(row.pk) && !hidden.has(row.rk) && !links.has(row.pk + '|' + row.rk));
}
