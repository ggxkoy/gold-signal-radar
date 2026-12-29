// Separate robustness study. This reads NBP daily publication DATES only.
// No synthetic timestamps, no joining these series to history.json, no training.
import { pathToFileURL } from 'node:url';
import { writeFile, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { DAY } from '../mirror-site/quant-engine.mjs';
import {
  MODEL,
  MOVE,
  dateKey,
  isWeekday,
  nextDay,
  trendDecision,
  classify,
  dailyStats,
  probabilityScores,
  distribution,
} from '../mirror-site/daily.mjs';

const START = '2013-01-01',
  END = '2025-12-31';
const positive = (x) => Number.isFinite(x) && x > 0;
function day(t) {
  const d = Date.parse(t) / DAY;
  if (!Number.isInteger(d) || dateKey(d) !== t)
    throw Error('Expected an ISO date');
  return d;
}
export function joinSeries(gold, fx, lagged = false) {
  const price = new Map(),
    rates = new Map();
  for (const p of gold) {
    const key = day(p.data);
    if (!positive(p.cena) || price.has(key))
      throw Error('Gold price invalid or duplicated');
    price.set(key, p.cena);
  }
  for (const p of fx) {
    const key = day(p.effectiveDate);
    if (!positive(p.mid) || rates.has(key))
      throw Error('CNY rate invalid or duplicated');
    rates.set(key, p.mid);
  }
  const dates = [...price.keys()]
    .filter((d) => isWeekday(d) && rates.has(d))
    .sort((a, b) => a - b);
  return dates
    .slice(lagged ? 1 : 0)
    .map((d, i) => ({
      d,
      value: price.get(d) / rates.get(lagged ? dates[i] : d),
    }));
}
export function study(series) {
  // All times below are integer publication dates, never interpreted as ticks.
  const values = new Map(series.map((p) => [p.d, p.value]));
  const rows = [];
  for (const [i, { d, value }] of series.entries()) {
    if (
      !positive(value) ||
      !Number.isInteger(d) ||
      !isWeekday(d) ||
      (i > 0 && d <= series[i - 1].d)
    )
      throw Error('Dates must increase, with positive values');
    const prior = series
      .slice(Math.max(0, i - 5), i)
      .filter((p) => d - p.d <= 10)
      .map((p) => p.value);
    const signal = trendDecision(value, prior);
    const target = nextDay(d);
    const row = { ...signal, at: d, target };
    row.distribution = distribution(row, rows);
    const exit = values.get(target);
    if (exit == null) {
      row.status = target > series.at(-1).d ? '等待' : '缺失到期报价';
    } else {
      row.actual = classify(exit - value);
      row.exitAt = target;
      row.exitQuoteAt = target;
      row.status = '已结算';
    }
    rows.push(row);
  }
  return rows;
}
export function report(rows) {
  const s = dailyStats(rows);
  const counts = {
    observations: s.observations,
    issued: s.issued,
    waiting: s.waiting,
    missing: s.missing,
    settled: s.settled,
    up: s.up,
    flat: s.neutral,
    down: s.down,
    hits: s.hits,
  };
  const bullish = rows.filter(
    (r) => r.direction === '涨' && r.status === '已结算',
  );
  return {
    ...counts,
    bullish: bullish.length,
    bullishHits: bullish.filter((r) => r.actual === '涨').length,
  };
}
export function summaries(rows) {
  const years = [...new Set(rows.map((r) => dateKey(r.at).slice(0, 4)))];
  return {
    full: report(rows),
    brier: probabilityScores(rows),
    early: report(rows.filter((r) => r.at < day('2021-01-01'))),
    recent: report(rows.filter((r) => r.at >= day('2021-01-01'))),
    yearly: years.map((year) => ({
      year,
      ...report(rows.filter((r) => dateKey(r.at).startsWith(year))),
    })),
  };
}
async function get(resource, from, to) {
  const url =
    'https://api.nbp.pl/api/' +
    resource +
    '/' +
    from +
    '/' +
    to +
    '/?format=json';
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'GoldSignalRadar research/2.0',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) {
        if (r.status === 403 || r.status === 429)
          throw new RangeError('Stop on denied or rate-limited access');
        throw Error('HTTP ' + r.status);
      }
      const rows = await r.json();
      const records =
        resource === 'cenyzlota'
          ? rows
          : rows.code === 'CNY' && rows.table === 'A'
            ? rows.rates
            : null;
      if (
        !Array.isArray(records) ||
        records.length < (to === '2026-08-31' ? 35 : 50) ||
        records.length > 70 ||
        records.some(
          (p) =>
            (p.data ?? p.effectiveDate) < from ||
            (p.data ?? p.effectiveDate) > to,
        )
      )
        throw Error('Incomplete or incorrect quarter ' + from);
      return records;
    } catch (error) {
      if (i === 2 || error instanceof RangeError) throw error;
      await delay((i + 1) * 1300);
    }
  }
}
export async function collect() {
  const gold = [],
    fx = [];
  for (let year = Number(START.slice(0, 4)); year <= 2026; year++) {
    for (let month = 0; month < 12; month += 3) {
      if (year === 2026 && month > 6) break;
      const from = dateKey(Date.UTC(year, month, 1) / DAY),
        to =
          year === 2026 && month === 6
            ? '2026-08-31'
            : dateKey(Date.UTC(year, month + 3, 1) / DAY - 1);
      const [prices, rates] = await Promise.all([
        get('cenyzlota', from, to),
        get('exchangerates/rates/a/cny', from, to),
      ]);
      gold.push(...prices);
      fx.push(...rates);
    }
    console.error(
      'Checked ' +
        year +
        ', ' +
        gold.length +
        ' gold and ' +
        fx.length +
        ' FX observations',
    );
  }
  return { gold, fx };
}
export function calculate({ gold, fx }) {
  const paired = joinSeries(gold, fx);
  const active = study(paired);
  const longSample = active.filter((r) => r.target <= day(END));
  const result = summaries(longSample);
  const next = active.filter(
    (r) => r.at > day(END) && r.target <= day('2026-08-31'),
  );
  const lagged = study(joinSeries(gold, fx, true));
  const lag = report(lagged.filter((r) => r.target <= day(END)));
  const lagNext = report(
    lagged.filter((r) => r.at > day(END) && r.target <= day('2026-08-31')),
  );
  return {
    model: MODEL,
    move: MOVE,
    provider: 'Narodowy Bank Polski',
    source: 'https://api.nbp.pl/en.html',
    start: START,
    end: END,
    first: dateKey(paired[0].d),
    last: dateKey(paired.at(-1).d),
    gold: gold.length,
    fx: fx.length,
    paired: paired.length,
    ...result,
    throughAugust: report(next),
    lag,
    lagNext,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const source = process.argv.find((a) => a.startsWith('--read='))?.slice(7);
  const temp = process.argv.find((a) => a.startsWith('--cache='))?.slice(8);
  const data = source
    ? JSON.parse(await readFile(source, 'utf8'))
    : await collect();
  if (temp) await writeFile(temp, JSON.stringify(data), { flag: 'wx' });
  const result = calculate(data);
  if (process.argv.includes('--save'))
    await writeFile(
      new URL('../mirror-site/nbp-study.json', import.meta.url),
      JSON.stringify(result, null, 2) + '\n',
    );
  console.log(JSON.stringify(result));
}
