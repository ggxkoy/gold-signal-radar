import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  DEFAULTS,
  VERSION,
  HOUR,
  DAY,
  forecastMetrics,
  newAccount,
  stepAccount,
} from '../mirror-site/quant-engine.mjs';
import {
  dailyStats,
  probabilityScores,
  auditPaper,
  longEvidence,
  sampling,
  q1Diagnostics,
  replayDaily,
  MODEL,
} from '../mirror-site/daily.mjs';
import { checkBundle, splitHistory } from '../mirror-site/daily-view.mjs';
import { missedMoves } from '../mirror-site/outcomes.mjs';
import { NEWS_RULE, newsSnapshot } from '../mirror-site/news.mjs';
import {
  RATE_RULE,
  rateSnapshot,
  compareDriver,
} from '../mirror-site/drivers.mjs';

function locked(row) {
  const record = { ...row };
  for (const key of [
    'status',
    'exit',
    'exitAt',
    'settledAt',
    'exitQuoteAt',
    'move',
    'actual',
    'correct',
  ])
    delete record[key];
  return record;
}
function appendOnly(before, after, label) {
  assert.ok(after.length >= before.length, label + ' records removed');
  before.forEach((row, i) => {
    if (row.status === '等待')
      assert.deepEqual(
        locked(after[i]),
        locked(row),
        label + ' original call changed',
      );
    else assert.deepEqual(after[i], row, label + ' closed row changed');
  });
}
export function checkAppend(previous, h, q, d) {
  const { data, history, quant } = previous;
  assert.ok(q.updatedAt >= quant.updatedAt, 'Time reversal');
  assert.deepEqual(
    h.slice(0, history.length),
    history,
    'Price history rewritten',
  );
  assert.deepEqual(d.predictions, data.predictions, 'Pre-Q1 archive rewritten');
  assert.equal(q.startedAt, quant.startedAt);
  assert.equal(q.account.startedAt, quant.account.startedAt);
  appendOnly(quant.forecasts, q.forecasts, 'Q1');
  if (quant.daily) {
    assert.equal(q.daily.startedAt, quant.daily.startedAt);
    assert.equal(q.daily.model, quant.daily.model);
    appendOnly(quant.daily.rows, q.daily.rows, 'Q2');
  } else if (q.daily)
    assert.equal(q.daily.startedAt, q.updatedAt, 'Backdated Q2 activation');
  for (const r of q.daily?.rows.slice(quant.daily?.rows.length ?? 0) ?? [])
    assert.equal(r.at, q.updatedAt, 'Backdated Q2 row');
}
export function validateBundle(d, h, q) {
  checkBundle(d, h, q);
  assert.equal(q.version, VERSION);
  assert.ok(
    q.startedAt <= q.updatedAt && q.account.startedAt === q.startedAt,
    'Q1 start',
  );
  assert.deepEqual(q.account.config, DEFAULTS);
  const index = new Map();
  let prev = 0,
    source = 0;
  for (const p of h) {
    assert.ok(
      Number.isSafeInteger(p.capturedAt) &&
        p.capturedAt <= q.updatedAt &&
        Math.floor(p.capturedAt / 60000) > Math.floor(prev / 60000),
      'Out-of-order or duplicate price',
    );
    assert.ok(
      p.quoteAt > source &&
        p.quoteAt <= p.capturedAt &&
        p.capturedAt - p.quoteAt <= HOUR,
      'Invalid gold timestamp',
    );
    assert.ok(
      p.usdCny > 0 &&
        p.usdOz > 0 &&
        Math.abs((p.usdOz * p.usdCny) / 31.1034768 - p.cnyGram) < 1e-7,
      'RMB conversion mismatch',
    );
    if (q.daily && p.capturedAt >= q.daily.startedAt)
      assert.ok(
        p.fxUpdatedAt <= p.capturedAt &&
          p.capturedAt - p.fxUpdatedAt <= 3 * DAY,
        'Missing or invalid FX timestamp',
      );
    index.set(p.capturedAt, p);
    prev = p.capturedAt;
    source = p.quoteAt;
  }
  let prior = 0;
  for (const r of q.forecasts) {
    const tick = index.get(r.at);
    assert.ok(
      tick &&
        r.entry === tick.cnyGram &&
        r.at >= q.startedAt &&
        r.at - prior >= DAY &&
        r.dueAt === r.at + DAY,
      'Q1 forecast reference',
    );
    prior = r.at;
  }
  assert.deepEqual(
    d.evaluation,
    forecastMetrics(q.forecasts),
    'Q1 metrics mismatch',
  );
  const replay = replayDaily(h, q.updatedAt);
  if (q.daily) {
    assert.equal(q.daily.model, MODEL);
    assert.ok(q.daily.startedAt <= q.updatedAt, 'Future activation date');
    const active = replay.filter((r) => r.at >= q.daily.startedAt);
    assert.equal(
      q.daily.rows.length,
      active.length,
      'Missing or extra Q2 records',
    );
    q.daily.rows.forEach((r, i) => {
      const { news, yieldSignal, ...record } = r;
      if (news?.rule) {
        assert.equal(news.rule, NEWS_RULE);
        if (r.at === q.updatedAt) {
          const snap = newsSnapshot(d.items, r.at);
          assert.deepEqual(news, {
            rule: NEWS_RULE,
            sources: snap.sources,
            count: snap.items.length,
            score: snap.score,
          });
        }
      }
      if (yieldSignal) {
        const y = yieldSignal;
        assert.equal(y.rule, RATE_RULE);
        assert.ok(
          y.observed <= r.at &&
            r.at - y.observed <= 36 * HOUR &&
            Date.parse(y.date) + DAY <= y.observed &&
            Date.parse(y.from) < Date.parse(y.date),
          'Yield observation time',
        );
        assert.equal(y.changeBp, Math.round((y.rate - y.prior) * 100));
        assert.equal(
          y.direction,
          y.changeBp < 0 ? '涨' : y.changeBp > 0 ? '跌' : '观望',
        );
      }
      if (r.at === q.updatedAt && Object.hasOwn(d, 'realYields'))
        assert.deepEqual(yieldSignal, rateSnapshot(d.realYields, r.at));
      assert.deepEqual(
        record,
        active[i],
        'Q2 call, probability, or settlement differs at ' + i,
      );
      if (news)
        assert.ok(
          Number.isInteger(news.sources) &&
            news.sources >= 0 &&
            news.count >= news.sources &&
            Math.abs(news.score) <= news.count,
          'Q2 news sample',
        );
    });
    assert.deepEqual(
      d.dailyEvaluation,
      dailyStats(q.daily.rows),
      'Q2 metrics mismatch',
    );
  }
}
export function verifyPaper(h, q) {
  // Reconstruct Q1 with only snapshots that existed at each decision.
  let account = newAccount(q.account.config, q.startedAt);
  for (let i = 0; i < h.length; i++)
    if (h[i].capturedAt >= q.startedAt)
      account = stepAccount(account, h.slice(0, i + 1), h[i].capturedAt);
  assert.deepEqual(
    account,
    q.account,
    'Q1 account cannot be reproduced from prices',
  );
}
export function report(d, h, q) {
  validateBundle(d, h, q);
  verifyPaper(h, q);
  const view = splitHistory(h, q);
  const metrics = (rows) => ({
    stats: dailyStats(rows),
    brier: probabilityScores(rows),
    up: missedMoves(rows, '涨'),
    down: missedMoves(rows, '跌'),
    long: longEvidence(rows, h),
  });
  return {
    asOf: d.updatedAt,
    snapshots: h.length,
    sampling: sampling(h, q.updatedAt),
    q1: {
      forecast: d.evaluation,
      coverage: q1Diagnostics(q.forecasts),
      paper: auditPaper(q.account, h),
    },
    q2: {
      model: MODEL,
      activatedAt: view.start ? new Date(view.start).toISOString() : null,
      beforeLaunch: metrics(view.trial),
      forward: metrics(view.live),
      comparisons: {
        yield: compareDriver(view.live, 'yield'),
        news: compareDriver(view.live, 'news'),
      },
    },
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const load = async (name) =>
    JSON.parse(
      await readFile(
        new URL('../mirror-site/' + name + '.json', import.meta.url),
        'utf8',
      ),
    );
  const data = await Promise.all(['data', 'history', 'quant-state'].map(load));
  console.log(JSON.stringify(report(...data), null, 2));
}
