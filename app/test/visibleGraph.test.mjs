import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleGraph } from '../src/lib/stores/visibleGraph.ts';

test('unfinished entities, mirrored requests and partial fixtures stay hidden', () => {
    const keep = [{ pk:'user', rk:'user_a' }, { pk:'group', rk:'group_a', state:'pending' }];
    const rows = [...keep, { pk:'group_a', rk:'user_a', state:'rejecting' },
        { pk:'user_a', rk:'group_a', state:'pending' },
        { pk:'comp', rk:'comp_a', state:'drawing' }, { pk:'round', rk:'round_a' },
        { pk:'comp_a', rk:'round_a' }, { pk:'round_a', rk:'match_a' },
        { pk:'match', rk:'match_a', state:'active' }, { pk:'club_x', rk:'match_a' },
        { pk:'team', rk:'team_a', state:'importing' }, { pk:'round', rk:'round_b', state:'closing' },
        { pk:'ladder', rk:'ladder_a', state:'rejected' }, { pk:'match', rk:'match_b', state:'withdrawing' }];
    assert.deepEqual(visibleGraph(rows), keep);
    assert.equal(rows[2].state, 'rejecting');
});
