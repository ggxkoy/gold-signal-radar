import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR,
  DAY,
  DEFAULTS,
  newAccount,
} from '../mirror-site/quant-engine.mjs';
import {
  advanceDaily,
  replayDaily,
  dailyStats,
  dailyPoints,
  dateKey,
  dayOf,
  nextDay,
  windowEnd,
  probabilityScores,
  distribution,
  classify,
  sampling,
  auditPaper,
  MODEL,
} from '../mirror-site/daily.mjs';

const monday = Date.UTC(2026, 11, 14);
function point(n, price, hour = 1) {
  const at = monday + n * DAY + hour * HOUR;
  return {
    capturedAt: at,
    quoteAt: at - 2000,
    cnyGram: price,
    fxUpdatedAt: at - HOUR,
  };
}
const past = [0, 1, 2, 3, 4].map((i) => point(i, 800 + i));
const now = point(7, 810);
const first = [...past, now];
const make = () => advanceDaily(null, first, now.capturedAt, now);

test('Beijing calendar, inclusive 08:00 and exclusive 18:00, weekend excluded', () => {
  const p = point(0, 801, 0);
  const valid = { ...p, quoteAt: p.capturedAt };
  const list = [
    p,
    valid,
    point(0, 811),
    point(1, 812, 10),
    point(5, 876),
    point(6, 867),
  ];
  assert.deepEqual([...dailyPoints(list, now.capturedAt).values()], [valid]);
  assert.equal(dateKey(nextDay(dayOf(point(4, 800).capturedAt))), '2026-12-21');
  assert.equal(dateKey(dayOf(Date.UTC(2026, 11, 14, 16))), '2026-12-15');
  assert.equal(dateKey(nextDay(dayOf(Date.UTC(2026, 11, 31)))), '2027-01-01');
});
test('reject future, stale, unknown or duplicated observations and invalid FX', () => {
  const p = point(1, 810);
  const invalid = [
    { ...p, cnyGram: Infinity },
    { ...p, quoteAt: null },
    { ...p, quoteAt: p.capturedAt + 1 },
    { ...p, quoteAt: p.capturedAt - 300001 },
    { ...p, fxUpdatedAt: p.capturedAt + 100 },
    { ...p, fxUpdatedAt: p.capturedAt - 4 * DAY },
    point(3, 820),
  ];
  assert.equal(dailyPoints(invalid, p.capturedAt).size, 0);
  const later = point(1, 780, 3);
  assert.deepEqual(
    [...dailyPoints([later, p, p], later.capturedAt).values()],
    [p],
  );
});
test('threshold includes ±3.8 and excludes smaller moves', () => {
  assert.equal(classify(803.8 - 800), '涨');
  assert.equal(classify(800 - 803.8), '跌');
  assert.equal(classify(3.79), '震荡');
  assert.equal(classify(-3.79), '震荡');
  assert.throws(() => classify(null));
});
test('anchor and mean use only prior observations within ten days, news is context only', () => {
  const result = make().rows[0];
  assert.equal(result.change, 10);
  assert.equal(result.mean, (801 + 802 + 803 + 804 + 810) / 5);
  assert.equal(result.direction, '涨');
  assert.equal(result.model, MODEL);
  const next = advanceDaily(null, first, now.capturedAt, now, {
    items: [{}],
    sources: 1,
    score: -1,
  });
  assert.equal(next.rows[0].direction, '涨');
  assert.equal(next.rows[0].news.score, -1);
  assert.equal(
    replayDaily([...past, point(18, 810)], monday + 20 * DAY).at(-1).reason,
    '样本不足',
  );
  const direction = (price) =>
    replayDaily([...past, point(7, price)], now.capturedAt).at(-1);
  assert.equal(direction(790).direction, '跌');
  assert.equal(direction(803).reason, '变化不足');
  const reversal = [
    point(0, 800),
    ...[1, 2, 3, 4].map((i) => point(i, 830)),
    now,
  ];
  assert.equal(replayDaily(reversal, now.capturedAt).at(-1).reason, '均价分歧');
});
test('one decision per day, no replay into the forward ledger and no same-day replacement', () => {
  const s = make(),
    later = point(7, 770, 5);
  assert.deepEqual(advanceDaily(s, first, now.capturedAt, now), s);
  assert.deepEqual(
    advanceDaily(s, [...first, later], later.capturedAt, later),
    s,
  );
  assert.equal(
    advanceDaily(null, first, now.capturedAt + HOUR, now).rows.length,
    0,
  );
  assert.equal(
    advanceDaily(null, [...first, later], later.capturedAt, later).rows.length,
    0,
  );
  assert.equal(advanceDaily(null, first, now.capturedAt).rows.length, 0);
  assert.throws(() =>
    advanceDaily({ ...s, model: 'bad' }, first, now.capturedAt),
  );
});
test('settlement uses first valid quote from target window, records neutral and does not resettle', () => {
  const s = make(),
    snap = structuredClone(s),
    p = point(8, 812),
    later = point(8, 815, 3);
  const settled = advanceDaily(
    s,
    [...first, later, p],
    later.capturedAt,
    later,
  );
  assert.deepEqual(s, snap);
  assert.equal(settled.rows[0].exit, 812);
  assert.equal(settled.rows[0].correct, false);
  assert.equal(settled.rows[0].actual, '震荡');
  assert.equal(settled.rows.length, 1);
  assert.deepEqual(
    advanceDaily(settled, [], later.capturedAt + DAY).rows,
    settled.rows,
  );
});
test('missing window stays missing even if a late quote or backfill appears', () => {
  const s = make(),
    end = windowEnd(s.rows[0].target);
  assert.deepEqual(advanceDaily(s, first, end - 1), s);
  const expired = advanceDaily(s, [...first, point(8, 820, 10)], end);
  assert.equal(expired.rows[0].status, '缺失到期报价');
  const backfilled = advanceDaily(
    expired,
    [...first, point(8, 818)],
    end + DAY,
  );
  assert.deepEqual(backfilled, expired);
  assert.equal(dailyStats(expired.rows).accuracy, null);
});
test('future prices cannot change the features or distribution of earlier calls', () => {
  const list = [
    ...first,
    point(8, 820),
    point(9, 805),
    point(10, 798),
    point(11, 800),
    point(14, 811),
  ];
  let state = null;
  for (const p of list) {
    state = advanceDaily(state, list, p.capturedAt, p);
    assert.deepEqual(state.rows, replayDaily(list, p.capturedAt));
  }
  const more = replayDaily([...list, point(15, 895)], monday + 16 * DAY);
  assert.deepEqual(more.slice(0, -2), state.rows.slice(0, -1));
  assert.deepEqual(more.at(-2).distribution, state.rows.at(-1).distribution);
  assert.throws(() => replayDaily(list));
});

test('same-sample baselines, abstentions, missing data and neutral outcomes are distinct', () => {
  const rows = [
    ['涨', '涨'],
    ['跌', '涨'],
    ['跌', '震荡'],
    ['观望', '跌'],
  ].map(([direction, actual]) => ({ status: '已结算', direction, actual }));
  rows.push(
    { direction: '跌', status: '等待' },
    { direction: '涨', status: '缺失到期报价' },
  );
  const m = dailyStats(rows);
  assert.equal(m.accuracy, 1 / 3);
  assert.equal(m.directional, 0.5);
  assert.equal(m.alwaysFlat, 1 / 3);
  assert.equal(m.alwaysUp, 2 / 3);
  assert.equal(m.downDirectional, 0);
  assert.equal(m.coverage, 5 / 6);
  assert.equal(m.missing, 1);
  assert.equal(m.waiting, 1);
  assert.equal(dailyStats([]).coverage, null);
});
test('probability counts exclude unknown results, scores use only eligible calls', () => {
  const row = { direction: '涨', at: 99 },
    prev = {
      direction: '涨',
      status: '已结算',
      actual: '跌',
      at: 70,
      exitAt: 99,
      exitQuoteAt: 97,
    };
  const d = distribution(row, [
    prev,
    { ...prev, exitAt: 100 },
    { ...prev, exitQuoteAt: 100 },
    { ...prev, status: '等待' },
  ]);
  assert.equal(d.known, 1);
  assert.deepEqual(d.counts, [0, 0, 1]);
  assert.ok(Math.abs(d.estimated.reduce((x, y) => x + y) - 1) < 1e-9);
  const r = {
    ...prev,
    distribution: { similar: 10, estimated: [0, 0, 1], base: [0.5, 0, 0.5] },
  };
  assert.deepEqual(
    probabilityScores([
      r,
      { ...prev, distribution: d },
      { ...r, direction: '观望' },
    ]),
    { count: 1, model: 0, baseline: 0.5 },
  );
});
test('paper benchmark starts with account inception, not the start of replay history', () => {
  const a = newAccount(DEFAULTS, past[1].capturedAt);
  a.lastAt = past[3].capturedAt;
  const m = auditPaper(a, past);
  assert.equal(m.total, 3);
  assert.equal(m.below, 3);
  assert.equal(m.firstAt, past[1].capturedAt);
  assert.equal(
    sampling([point(0, 800), point(0, 801, 2), point(0, 802, 5)], monday + DAY)
      .median,
    2,
  );
});
