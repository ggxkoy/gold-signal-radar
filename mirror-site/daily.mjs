// Q2 uses one immutable observation per Beijing weekday. No browser-side ledger writes.
import { HOUR, DAY, pointsOf, DEFAULTS } from './quant-engine.mjs';

export const MODEL = 'q2-trend-5-v1';
export const MOVE = 3.8;
const OFFSET = 8 * HOUR;
const HORIZON = 10 * HOUR;
const EPS = 1e-8;
const STALE = 5 * 60000;
const num = (v) => Number.isFinite(v) && v > 0;
export const dayOf = (t) => Math.floor((t + OFFSET) / DAY);
export const dateKey = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const weekday = (day) => new Date(day * DAY).getUTCDay();
export const isWeekday = (d) => weekday(d) % 6 !== 0;
// 08:00 China time is 00:00 UTC. Weekends are skipped, holidays are not guessed.
export const windowOpen = (d) => d * DAY;
export const windowEnd = (d) => windowOpen(d) + HORIZON;
export function nextDay(d) {
  do {
    d++;
  } while (!isWeekday(d));
  return d;
}
export function classify(change) {
  if (!Number.isFinite(change)) throw new Error('缺少价格变化');
  return change >= MOVE - EPS ? '涨' : change <= -MOVE + EPS ? '跌' : '震荡';
}
function accepted(p, now) {
  if (!p || !num(p.cnyGram) || !num(p.capturedAt) || !num(p.quoteAt))
    return false;
  const d = dayOf(p.capturedAt);
  return (
    isWeekday(d) &&
    p.quoteAt >= windowOpen(d) &&
    p.capturedAt < windowEnd(d) &&
    p.quoteAt <= p.capturedAt &&
    p.capturedAt <= now &&
    p.capturedAt - p.quoteAt <= STALE &&
    (p.fxUpdatedAt == null ||
      (num(p.fxUpdatedAt) &&
        p.fxUpdatedAt <= p.capturedAt &&
        p.capturedAt - p.fxUpdatedAt <= 3 * DAY))
  );
}
export function dailyPoints(points, now) {
  const days = new Map();
  for (const p of pointsOf(
    points.filter((p) => accepted(p, now)),
    now,
  )) {
    const d = dayOf(p.capturedAt);
    if (!days.has(d)) days.set(d, p);
  }
  return days;
}
export function trendDecision(price, prior) {
  if (!num(price) || prior.some((value) => !num(value)) || prior.length > 5)
    throw new Error('Invalid price window');
  const valid = prior.length === 5;
  const change = valid ? price - prior[0] : null;
  const mean = valid
    ? (prior.slice(1).reduce((n, x) => n + x, 0) + price) / 5
    : null;
  const momentum = valid ? classify(change) : null;
  const aligned =
    (momentum === '涨' && price > mean) || (momentum === '跌' && price < mean);
  const reason = !valid
    ? '样本不足'
    : momentum === '震荡'
      ? '变化不足'
      : !aligned
        ? '均价分歧'
        : '趋势一致';
  return { change, mean, direction: aligned ? momentum : '观望', reason };
}
function decision(p, previous) {
  const d = dayOf(p.capturedAt);
  const prior = previous
    .filter((v) => dayOf(v.capturedAt) >= d - 10 && dayOf(v.capturedAt) < d)
    .slice(-5);
  return {
    model: MODEL,
    day: d,
    at: p.capturedAt,
    quoteAt: p.quoteAt,
    entry: p.cnyGram,
    anchorAt: prior[0]?.capturedAt ?? null,
    count: prior.length,
    ...trendDecision(
      p.cnyGram,
      prior.map((v) => v.cnyGram),
    ),
    target: nextDay(d),
    status: '等待',
  };
}
function settle(row, p, now) {
  if (row.status !== '等待') return row;
  if (
    accepted(p, now) &&
    dayOf(p.capturedAt) === row.target &&
    p.quoteAt > row.at
  ) {
    const change = p.cnyGram - row.entry;
    const actual = classify(change);
    return {
      ...row,
      status: '已结算',
      exitAt: p.capturedAt,
      exitQuoteAt: p.quoteAt,
      exit: p.cnyGram,
      move: change,
      actual,
      correct: row.direction === '观望' ? null : actual === row.direction,
    };
  }
  if (now >= windowEnd(row.target)) return { ...row, status: '缺失到期报价' };
  return row;
}

// This is exploratory only. Stop both feature lookup and outcome lookup at the supplied cutoff.
export function replayDaily(points, cutoff) {
  if (!Number.isFinite(cutoff)) throw new Error('请指定历史回放截止时间');
  const days = dailyPoints(points, cutoff);
  const previous = [],
    rows = [];
  for (const [d, p] of days) {
    const row = decision(p, previous);
    row.distribution = distribution(row, rows);
    rows.push(settle(row, days.get(nextDay(d)), cutoff));
    previous.push(p);
    if (previous.length > 5) previous.shift();
  }
  return rows;
}
export function advanceDaily(
  state,
  points,
  now,
  received = null,
  context = null,
) {
  if (!num(now)) throw new Error('运行时间无效');
  if (
    state &&
    (state.model !== MODEL ||
      !num(state.startedAt) ||
      !Array.isArray(state.rows))
  ) {
    throw new Error('Q2 模型或台账异常，请检查版本');
  }
  const startedAt = state?.startedAt ?? now;
  if (now < startedAt) throw new Error('系统时钟早于记录起点');
  const days = dailyPoints(points, now);
  const rows = (state?.rows ?? []).map((row) =>
    settle(row, days.get(row.target), now),
  );
  const d = dayOf(now),
    first = days.get(d);
  // A delayed update may settle past decisions. It may never create a historic decision.
  if (
    first &&
    received &&
    received.capturedAt === now &&
    first.capturedAt === now &&
    first.quoteAt === received.quoteAt &&
    first.cnyGram === received.cnyGram &&
    now >= startedAt &&
    !rows.some((r) => r.day === d)
  ) {
    const row = decision(first, [...days.values()]);
    row.distribution = distribution(row, replayDaily(points, now));
    if (context)
      row.news = {
        sources: context.sources,
        count: context.items.length,
        score: context.score,
      };
    rows.push(row);
  }
  return { model: MODEL, startedAt, rows };
}
function frac(a, n) {
  return n ? a / n : null;
}
export function dailyStats(rows) {
  const signals = rows.filter(
    (r) => r.direction === '涨' || r.direction === '跌',
  );
  const settled = signals.filter((r) => r.status === '已结算');
  const up = settled.filter((r) => r.actual === '涨').length,
    down = settled.filter((r) => r.actual === '跌').length;
  const effective = up + down,
    hits = settled.filter((r) => r.direction === r.actual).length;
  const neutral = settled.length - effective;
  const count = (s) => signals.filter((r) => r.status === s).length;
  return {
    observations: rows.length,
    issued: signals.length,
    abstained: rows.length - signals.length,
    coverage: frac(signals.length, rows.length),
    settled: settled.length,
    missing: count('缺失到期报价'),
    waiting: count('等待'),
    hits,
    effective,
    neutral,
    up,
    down,
    accuracy: frac(hits, settled.length),
    directional: frac(hits, effective),
    alwaysUp: frac(up, settled.length),
    alwaysDown: frac(down, settled.length),
    alwaysFlat: frac(neutral, settled.length),
    upDirectional: frac(up, effective),
    downDirectional: frac(down, effective),
  };
}

// Same observation dates, same transaction costs as the paper account.
export function auditPaper(account, history) {
  const points = pointsOf(history, account.lastAt ?? 0).filter(
    (p) => p.capturedAt >= account.startedAt,
  );
  const c = account.config,
    first = points[0],
    last = points.at(-1);
  const ratio =
    ((1 - c.fee) * (1 - c.slippage)) / ((1 + c.fee) * (1 + c.slippage));
  const hold =
    first && last
      ? c.maxAllocation * ((last.cnyGram / first.cnyGram) * ratio - 1)
      : null;
  const below = points.filter((p) => p.cnyGram < c.buyBelow).length;
  const pnl = (account.equity ?? c.capital) - c.capital;
  const wins = account.trades.filter((t) => t.pnl > 0).length;
  return {
    hold,
    pnl,
    wins,
    losses: account.trades.filter((t) => t.pnl < 0).length,
    returnPct: pnl / c.capital,
    below,
    total: points.length,
    firstAt: first?.capturedAt,
    lastAt: last?.capturedAt,
  };
}
export function sampling(history, now) {
  const p = pointsOf(history, now).filter(
    (x) => x.capturedAt >= now - 30 * DAY,
  );
  const gaps = p
    .slice(1)
    .map((x, i) => (x.capturedAt - p[i].capturedAt) / HOUR)
    .sort((a, b) => a - b);
  const i = Math.floor(gaps.length / 2);
  return {
    samples: p.length,
    median: gaps.length ? (gaps[i] + gaps[gaps.length - 1 - i]) / 2 : null,
    latest: p.at(-1)?.capturedAt,
  };
}
export function q1Diagnostics(rows) {
  const noNews = rows.filter((r) => r.news?.length === 0).length;
  const many = rows.filter(
    (r) => new Set((r.news ?? []).map((x) => x.source)).size >= 2,
  ).length;
  const gaps = rows.filter((r) => r.reasons?.[0]?.includes('等待')).length;
  return { total: rows.length, noNews, many, gaps };
}

// A per-gram diagnostic, not a fill. The reference price was not known
// before publication. Count how often even a later quote was available.
export function longEvidence(rows, history, config = DEFAULTS) {
  const bids = rows.filter((r) => r.direction === '涨');
  const settled = bids.filter((r) => r.status === '已结算');
  const points = pointsOf(history);
  const net = settled.map(
    (r) =>
      r.exit * (1 - config.slippage) * (1 - config.fee) -
      r.entry * (1 + config.slippage) * (1 + config.fee),
  );
  const timely = settled.filter((r) =>
    points.some(
      (p) =>
        p.capturedAt > r.at &&
        p.quoteAt > r.at &&
        p.capturedAt <= r.at + 6 * HOUR &&
        p.capturedAt < r.exitAt &&
        p.quoteAt <= p.capturedAt &&
        p.capturedAt - p.quoteAt <= HOUR,
    ),
  );
  return {
    calls: bids.length,
    settled: settled.length,
    hits: settled.filter((r) => r.actual === '涨').length,
    positive: net.filter((n) => n > 0).length,
    meanNet: net.length ? net.reduce((a, b) => a + b, 0) / net.length : null,
    timely: timely.length,
  };
}

// Both prices are from the customer's perspective, inclusive of spread.
// Optional round-trip fees are separate fixed RMB per gram.
export function bankBreakEven(buy, sell, extra = 0) {
  if (
    !num(buy) ||
    !num(sell) ||
    sell > buy ||
    !Number.isFinite(extra) ||
    extra < 0
  )
    return null;
  const spread = buy - sell,
    rise = spread + extra;
  return { spread, rise, exit: buy + extra, remaining: MOVE - rise };
}

export const CLASSES = ['涨', '震荡', '跌'];
const PRIOR_N = 10;
// The forecast distribution and its unconditional benchmark can only use
// outcomes already known when the quote arrived, including yesterday's result.
export function distribution(row, priorRows) {
  const outcomes = priorRows.filter(
    (v) =>
      v.at < row.at &&
      v.status === '已结算' &&
      v.exitAt <= row.at &&
      v.exitQuoteAt <= row.at &&
      CLASSES.includes(v.actual) &&
      v.reason !== '样本不足',
  );
  const similar = outcomes.filter((v) => v.direction === row.direction);
  const counts = CLASSES.map(
    (c) => similar.filter((v) => v.actual === c).length,
  );
  const base = CLASSES.map(
    (c) =>
      (1 + outcomes.filter((v) => v.actual === c).length) /
      (outcomes.length + 3),
  );
  const estimated = base.map(
    (p, i) => (counts[i] + PRIOR_N * p) / (similar.length + PRIOR_N),
  );
  return {
    known: outcomes.length,
    similar: similar.length,
    counts,
    base,
    estimated,
  };
}
export function probabilityScores(rows) {
  const eligible = rows.filter(
    (r) =>
      r.status === '已结算' &&
      r.direction !== '观望' &&
      r.distribution?.similar >= 10,
  );
  if (!eligible.length) return { count: 0, model: null, baseline: null };
  const average = (field) =>
    eligible.reduce(
      (sum, r) =>
        sum +
        CLASSES.reduce(
          (s, c, i) =>
            s + (r.distribution[field][i] - Number(c === r.actual)) ** 2,
          0,
        ),
      0,
    ) / eligible.length;
  return {
    count: eligible.length,
    model: average('estimated'),
    baseline: average('base'),
  };
}
