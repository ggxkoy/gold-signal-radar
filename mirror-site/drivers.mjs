import { DAY, HOUR } from './quant-engine.mjs';
const UNIT = 31.1034768;
const ok = (n) => Number.isFinite(n) && n > 0;
// Split the cross term equally. This reconciles exactly to the change in CNY/g.
export function attribution(a, b) {
  if (![a?.usdOz, a?.usdCny, b?.usdOz, b?.usdCny].every(ok)) return null;
  const metal = ((b.usdOz - a.usdOz) * (a.usdCny + b.usdCny)) / (2 * UNIT);
  const currency = ((b.usdCny - a.usdCny) * (a.usdOz + b.usdOz)) / (2 * UNIT);
  return { metal, currency, total: metal + currency };
}
export const RATE_RULE = 'real-10y-d5-v1';
export const yieldURL = (year) =>
  'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_real_yield_curve&field_tdr_date_value=' +
  year;
const isoDate = (s) =>
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
export function parseRealRates(xml, now) {
  const series = [];
  for (const m of String(xml).matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const read = (key) =>
      m[1]
        .match(
          new RegExp('<' + key + '(?:\\s[^>]*)?>([^<]+)</' + key + '>', 'i'),
        )?.[1]
        .trim();
    const date = read('d:NEW_DATE')?.slice(0, 10),
      at = Date.parse(read('updated'));
    const value = read('d:TC_10YEAR'),
      rate = Number(value);
    if (
      !isoDate(date) ||
      !ok(at) ||
      !value ||
      !Number.isFinite(rate) ||
      Math.abs(rate) > 30 ||
      at > now ||
      at < Date.parse(date) ||
      Date.parse(date) + DAY > now
    )
      continue;
    series.push({ date, at, rate });
  }
  return series;
}
export function combineRates(rows, now) {
  const series = new Map();
  for (const row of rows) {
    if (
      !isoDate(row?.date) ||
      !ok(row.at) ||
      row.at > now ||
      row.at < Date.parse(row.date) ||
      Date.parse(row.date) + DAY > now ||
      !Number.isFinite(row.rate) ||
      Math.abs(row.rate) > 30
    )
      continue;
    if (!series.has(row.date) || series.get(row.date).at < row.at)
      series.set(row.date, row);
  }
  const ordered = [...series.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-6);
  if (ordered.length !== 6) return null;
  return { fetchedAt: now, series: ordered };
}
export function rateSnapshot(source, at) {
  if (
    !source ||
    !ok(source.fetchedAt) ||
    source.fetchedAt > at ||
    at - source.fetchedAt > 36 * HOUR ||
    source.series?.length !== 6
  )
    return null;
  const clean = combineRates(source.series, source.fetchedAt);
  if (!clean) return null;
  const a = clean.series[0],
    b = clean.series.at(-1);
  if (
    at - Date.parse(b.date) > 6 * DAY ||
    Date.parse(b.date) - Date.parse(a.date) > 14 * DAY
  )
    return null;
  const changeBp = Math.round((b.rate - a.rate) * 100);
  return {
    rule: RATE_RULE,
    observed: clean.fetchedAt,
    date: b.date,
    from: a.date,
    rate: b.rate,
    prior: a.rate,
    changeBp,
    direction: changeBp < 0 ? '涨' : changeBp > 0 ? '跌' : '观望',
  };
}
export function compareDriver(rows, kind) {
  const checked = rows.filter(
    (r) => r.direction !== '观望' && r.status === '已结算',
  );
  const usable = checked
    .map((r) => ({
      r,
      p:
        kind === 'yield'
          ? r.yieldSignal?.direction
          : r.news?.score > 0
            ? '涨'
            : r.news?.score < 0
              ? '跌'
              : null,
    }))
    .filter((v) => v.p === '涨' || v.p === '跌');
  const correct = usable.filter((v) => v.p === v.r.actual).length;
  const matched = usable.filter((v) => v.p === v.r.direction);
  return {
    total: checked.length,
    n: usable.length,
    hits: correct,
    trendHits: usable.filter((v) => v.r.direction === v.r.actual).length,
    agreed: matched.length,
    agreedHits: matched.filter((v) => v.p === v.r.actual).length,
  };
}
