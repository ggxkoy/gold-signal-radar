import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY,
  HOUR,
  VERSION,
  DEFAULTS,
  newAccount,
  stepAccount,
  forecastMetrics,
} from '../mirror-site/quant-engine.mjs';
import {
  advanceDaily,
  bankBreakEven,
  longEvidence,
  dailyStats,
  windowEnd,
} from '../mirror-site/daily.mjs';
import {
  asCsv,
  splitHistory,
  checkBundle,
  forecastLabel,
  filteredRows,
  verdict,
} from '../mirror-site/daily-view.mjs';
import { fetchMarket, newer, validFX } from '../mirror-site/market.mjs';
import {
  checkAppend,
  validateBundle,
  verifyPaper,
} from '../scripts/audit-forecasts.mjs';

const now = Date.UTC(2026, 11, 28, 1),
  clock = () => now;
const cached = { usdCny: 6.8, fxUpdatedAt: now - HOUR };
const stale = { usdCny: 6.7, fxUpdatedAt: now - 2 * DAY };
const gold = { price: 3500, updatedAt: new Date(now - 5000).toISOString() };
const fx = { rates: { CNY: 6.83 }, time_last_update_unix: (now - HOUR) / 1000 };
test('refresh the gold quote without downloading the daily rate again', async () => {
  const urls = [];
  const m = await fetchMarket(
    async (u) => {
      urls.push(u);
      return gold;
    },
    cached,
    true,
    clock,
  );
  assert.equal(urls.length, 1);
  assert.equal(m.usdCny, cached.usdCny);
  assert.equal(m.cnyGram, (gold.price * cached.usdCny) / 31.1034768);
  const next = await fetchMarket(
    async (u) => (u.includes('gold-api') ? gold : fx),
    stale,
    true,
    clock,
  );
  assert.equal(next.usdCny, fx.rates.CNY);
  assert.equal(
    newer(m, { ...m, updatedAt: new Date(now - HOUR).toISOString() }),
    m,
  );
  assert.equal(newer(null, m), m);
});
test('expired FX, future and stale gold prices never masquerade as fresh quotes', async () => {
  const err = async (u) => {
    if (u.includes('gold-api')) return gold;
    throw Error('feed unavailable');
  };
  assert.equal(
    (await fetchMarket(err, stale, true, clock)).usdCny,
    stale.usdCny,
  );
  assert.equal(validFX({ ...stale, fxUpdatedAt: now - DAY * 4 }, now), false);
  assert.equal(validFX({ ...stale, fxUpdatedAt: now + 1 }, now), false);
  await assert.rejects(fetchMarket(err, null, true, clock), /汇率/);
  await assert.rejects(fetchMarket(err, null, false, clock), /汇率/);
  for (const at of [now + 1, now - HOUR - 1]) {
    await assert.rejects(
      fetchMarket(
        async () => ({ ...gold, updatedAt: new Date(at).toISOString() }),
        cached,
        true,
        clock,
      ),
      /金价/,
    );
  }
});
const point = (day, price, hour = 0) => {
  const at = now + (day - 7) * DAY + hour * HOUR;
  return {
    capturedAt: at,
    quoteAt: at - 1000,
    cnyGram: price,
    usdCny: 6.8,
    usdOz: (price * 31.1034768) / 6.8,
    fxUpdatedAt: at - HOUR,
  };
};
const old = [0, 1, 2, 3, 4].map((i) => point(i, 800 + i)),
  start = point(7, 810),
  exit = point(8, 814);
const prior = [...old, start];
const ticks = [...prior, exit];
const launch = advanceDaily(null, prior, now, start);
const final = advanceDaily(launch, ticks, exit.capturedAt, exit);
function bundle(points, daily) {
  const updatedAt = points.at(-1).capturedAt,
    startedAt = points[0].capturedAt;
  let a = newAccount(DEFAULTS, startedAt);
  for (const p of points) a = stepAccount(a, points, p.capturedAt);
  const data = {
    engineVersion: VERSION,
    updatedAt: new Date(updatedAt).toISOString(),
    historySize: points.length,
    dailyEvaluation: dailyStats(daily.rows),
    evaluation: forecastMetrics([]),
    predictions: [],
  };
  const quant = {
    version: VERSION,
    startedAt,
    updatedAt,
    account: a,
    forecasts: [],
    daily,
  };
  return { history: points, quant, data };
}
const pre = bundle(prior, launch),
  post = bundle(ticks, final);
test('trial and live rows are disjoint even when a trial settles after launch', () => {
  const { trial, live } = splitHistory(ticks, post.quant);
  assert.equal(trial.length, 5);
  assert.equal(live.length, 2);
  assert.equal(trial.at(-1).exitAt, live[0].at);
  assert.equal(live[0].status, '已结算');
  assert.equal(launch.rows[0].status, '等待');
  const delayed = advanceDaily(null, prior, now + HOUR);
  assert.equal(delayed.rows.length, 0);
  assert.equal(
    advanceDaily(
      delayed,
      [...prior, point(7, 815, 2)],
      now + 2 * HOUR,
      point(7, 815, 2),
    ).rows.length,
    0,
  );
  assert.equal(forecastLabel(launch.rows[0], now, false), '历史试算');
  assert.equal(forecastLabel(launch.rows[0], now, true), '偏涨');
  assert.equal(
    forecastLabel(launch.rows[0], windowEnd(launch.rows[0].target), true),
    '等待后台核对',
  );
  assert.equal(
    forecastLabel(final.rows[0], exit.capturedAt, true),
    '上次已核对',
  );
});
test('compare same-date baseline and preserve empty samples', () => {
  assert.match(verdict(dailyStats([])), /暂缺/);
  assert.match(verdict(dailyStats(final.rows)), /未超过/);
  assert.match(
    verdict(
      dailyStats([{ direction: '涨', actual: '震荡', status: '已结算' }]),
    ),
    /全部遇到震荡/,
  );
});
test('CSV includes a provenance tag and handles outcomes, missing and omitted directions', () => {
  const { all } = splitHistory(ticks, post.quant);
  const exp = asCsv(all, '历史试算');
  assert.equal(exp.split('\r\n').length, all.length + 1);
  assert.equal(exp.includes('历史试算'), true);
  assert.ok(exp.includes('2026-12-28 09:00'));
  assert.equal(exp.includes('undefined'), false);
  assert.equal(filteredRows(all, 'calls').length, 2);
  assert.equal(filteredRows(all, 'pass').length, 5);
  assert.equal(filteredRows(all, 'wrong').length, 0);
  const missing = advanceDaily(launch, prior, windowEnd(launch.rows[0].target));
  assert.equal(filteredRows(missing.rows, 'missing').length, 1);
});
test('bank cost threshold accounts for spread exactly once and allows explicit extra fees', () => {
  assert.equal(bankBreakEven(780, 781), null);
  assert.equal(bankBreakEven(780, null), null);
  assert.equal(bankBreakEven(780, 779, -0.1), null);
  assert.equal(bankBreakEven(780, 779, Infinity), null);
  const sample = bankBreakEven(780, 777, 0.8);
  assert.equal(sample.exit, 780.8);
  assert.ok(Math.abs(sample.remaining) < 1e-8);
  assert.equal(bankBreakEven(780, 775).remaining < 0, true);
});
test('per-gram cost diagnostic excludes missing, waiting, bearish and abstained forecasts', () => {
  const late = point(7, 811, 7);
  const results = longEvidence(
    [
      ...final.rows,
      { status: '已结算', direction: '跌' },
      { status: '缺失到期报价', direction: '涨' },
    ],
    [...prior, late, exit],
  );
  assert.equal(results.settled, 1);
  assert.equal(results.hits, 1);
  assert.equal(results.timely, 0);
  assert.equal(results.positive, 1);
  assert.ok(
    Math.abs(results.meanNet - (814 * 0.999 * 0.9995 - 810 * 1.001 * 1.0005)) <
      1e-9,
  );
  assert.equal(
    longEvidence(final.rows, [...prior, point(7, 811, 5), exit]).timely,
    1,
  );
});
test('a stale deployment cannot mix the ledger with another deployment', () => {
  checkBundle(post.data, post.history, post.quant);
  assert.throws(() => checkBundle(pre.data, post.history, post.quant));
  assert.throws(() => checkBundle(post.data, pre.history, post.quant));
  assert.throws(() =>
    checkBundle(post.data, post.history, {
      ...post.quant,
      daily: { ...final, model: 'q3' },
    }),
  );
});
test('audit detects rewritten calls, prices, probabilities and paper balance', () => {
  validateBundle(post.data, ticks, post.quant);
  verifyPaper(ticks, post.quant);
  checkAppend(pre, ticks, post.quant, post.data);
  const modified = structuredClone(post.quant);
  modified.daily.rows[0].distribution.base[0] = 0.99;
  assert.throws(() => checkAppend(pre, ticks, modified, post.data));
  assert.throws(() => validateBundle(post.data, ticks, modified));
  assert.throws(() =>
    checkAppend(pre, [...ticks].reverse(), post.quant, post.data),
  );
  const changed = structuredClone(post.quant);
  changed.account.cash += 100;
  assert.throws(() => verifyPaper(ticks, changed));
  assert.throws(() =>
    validateBundle(
      post.data,
      [{ ...ticks[0], usdCny: 10 }, ...ticks.slice(1)],
      post.quant,
    ),
  );
});
