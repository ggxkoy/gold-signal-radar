import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missedMoves } from '../mirror-site/outcomes.mjs';
import { filteredRows, recallText } from '../mirror-site/daily-view.mjs';
import { rollingTest, scores } from '../scripts/check-magnitude.mjs';

const settled = (direction, actual, reason) => ({
  status: '已结算',
  direction,
  actual,
  reason,
});
test('recall includes abstentions and treats warm-up separately from opposite calls', () => {
  const rows = [
    settled('涨', '涨'),
    settled('跌', '涨'),
    settled('观望', '涨', '样本不足'),
    settled('观望', '涨', '均价分歧'),
    settled('跌', '震荡'),
    settled('涨', '跌'),
    { direction: '观望', status: '等待' },
    { direction: '涨', status: '缺失到期报价' },
  ];
  assert.deepEqual(missedMoves(rows, '涨'), {
    actual: 4,
    hit: 1,
    misses: 3,
    opposite: 1,
    abstained: 2,
    insufficient: 1,
    recall: 0.25,
  });
  assert.match(recallText(rows, '涨'), /报对 1 次（25.0%），漏报 3 次/);
  assert.match(recallText(rows, '跌'), /报对 0 次/);
  assert.deepEqual(filteredRows(rows, 'missedUp'), rows.slice(1, 4));
  assert.deepEqual(filteredRows(rows, 'missedDown'), [rows[5]]);
  assert.equal(missedMoves([], '涨').recall, null);
  assert.match(recallText([], '跌'), /暂无/);
  assert.throws(() => missedMoves(rows, '震荡'));
});
test('a known outcome is eligible at its exit and a later result cannot change earlier estimates', () => {
  const rows = Array.from({ length: 22 }, (_, i) => ({
    at: i,
    exitAt: i + 1,
    exitQuoteAt: i + 1,
    ...settled('观望', i % 2 ? '震荡' : '涨'),
  }));
  assert.deepEqual(rollingTest(rows.slice(0, 20)), []);
  const earlier = rollingTest(rows.slice(0, 21))[0];
  assert.equal(earlier.recent, 0.5);
  assert.equal(earlier.full, 0.5);
  assert.equal(earlier.actual, 1);
  assert.deepEqual(rollingTest(rows)[0], earlier);
  assert.deepEqual(rollingTest(rows.slice().reverse()).at(-1), earlier);
  assert.equal(scores(rows).evaluated, 2);
  assert.equal(scores(rows).recent.hits, 1);
  assert.equal(scores(rows).recent.brier, 0.25);
  rows[0].exitQuoteAt = 99;
  assert.equal(rollingTest(rows)[0].at, 21);
  rows[1].status = '缺失到期报价';
  assert.equal(scores(rows).full.brier, null);
});
