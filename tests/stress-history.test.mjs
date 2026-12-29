import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { joinSeries, study, report } from '../scripts/stress-history.mjs';
import { DAY } from '../mirror-site/quant-engine.mjs';
import { MODEL, MOVE, replayDaily, dateKey } from '../mirror-site/daily.mjs';
const monday = Date.UTC(2026, 11, 14) / DAY;
const list = [0, 1, 2, 3, 4, 7, 8, 10, 11, 14, 15, 16].map((d, i) => ({
  d: d + monday,
  value: [800, 801, 802, 803, 804, 810, 806, 795, 793, 800, 804, 805][i],
}));
test('match PLN per gram divided by PLN per CNY by date without filling gaps', () => {
  const g = list.map((row) => ({ data: dateKey(row.d), cena: row.value / 2 }));
  const f = list.map((row) => ({ effectiveDate: dateKey(row.d), mid: 0.5 }));
  assert.deepEqual(joinSeries(g, f), list);
  assert.deepEqual(joinSeries(g, f.slice(1)), list.slice(1));
  assert.throws(() => joinSeries(g, [...f, f[1]]));
  assert.throws(() => joinSeries(g, [{ ...f[0], mid: 0 }]));
  f[0].mid = 0.25;
  assert.equal(joinSeries(g, f, true)[0].value, 2 * list[1].value);
});
test('date-only study and online forecast engine agree on common observations', () => {
  const obs = list.map((p) => ({
    capturedAt: p.d * DAY,
    quoteAt: p.d * DAY,
    cnyGram: p.value,
  }));
  const replay = replayDaily(obs, obs.at(-1).capturedAt);
  const rows = study(list);
  for (const [i, r] of rows.entries()) {
    for (const key of [
      'actual',
      'status',
      'reason',
      'direction',
      'change',
      'mean',
      'target',
      'distribution',
    ])
      assert.deepEqual(r[key], replay[i][key]);
  }
  assert.deepEqual(report(rows).missing, 1);
  assert.equal(rows.at(-1).status, '等待');
  assert.deepEqual(
    study(list.slice(0, 7)).at(-1).distribution,
    rows[6].distribution,
  );
});
test('independent data is separate and every reported sample reconciles', async () => {
  const data = JSON.parse(
    await readFile(
      new URL('../mirror-site/nbp-study.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(data.model, MODEL);
  assert.equal(data.move, MOVE);
  assert.equal(data.provider, 'Narodowy Bank Polski');
  assert.equal(data.yearly.length, 13);
  assert.equal(data.last, '2026-08-31');
  const blocks = [
    data.full,
    data.early,
    data.recent,
    data.lag,
    data.throughAugust,
    data.lagNext,
    ...data.yearly,
  ];
  for (const b of blocks) {
    assert.equal(b.settled + b.waiting + b.missing, b.issued);
    assert.equal(b.up + b.down + b.flat, b.settled);
    assert.ok(
      b.issued <= b.observations &&
        b.hits <= b.up + b.down &&
        b.bullishHits <= b.hits,
    );
  }
  for (const k of Object.keys(data.full)) {
    assert.equal(data.full[k], data.early[k] + data.recent[k]);
    assert.equal(
      data.full[k],
      data.yearly.reduce((s, r) => s + r[k], 0),
    );
  }
});
