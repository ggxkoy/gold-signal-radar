import test from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, DAY } from '../mirror-site/quant-engine.mjs';
import {
  attribution,
  compareDriver,
  rateSnapshot,
  parseRealRates,
  combineRates,
} from '../mirror-site/drivers.mjs';
import { treasury } from '../scripts/treasury.mjs';
import { news } from '../scripts/update-pages-data.mjs';
const jan = Date.UTC(2027, 0, 6, 2);
function make(entries) {
  return (
    '<feed>' +
    entries
      .map(
        ([date, y]) =>
          '<entry><updated>' +
          date +
          'T21:00:00Z</updated><d:NEW_DATE m:type="Edm.DateTime">' +
          date +
          'T00:00:00</d:NEW_DATE><d:TC_10YEAR m:type="Edm.Double">' +
          y +
          '</d:TC_10YEAR></entry>',
      )
      .join('') +
    '</feed>'
  );
}
const dec = make([
  ['2026-12-28', 2.7],
  ['2026-12-29', 2.76],
  ['2026-12-30', 2.8],
  ['2026-12-31', 2.85],
]);
const top = make([
  ['2027-01-04', 2.81],
  ['2027-01-05', 2.88],
  ['2027-01-06', 2.95],
]);
test('two symmetric contributions reconcile to every gram without a residual FX interaction', () => {
  const a = { usdCny: 6.82, usdOz: 3900 },
    b = { usdCny: 6.74, usdOz: 4000 };
  const v = attribution(a, b),
    rev = attribution(b, a);
  assert.ok(
    Math.abs(v.total - (4000 * 6.74 - 3900 * 6.82) / 31.1034768) < 1e-10,
  );
  assert.equal(v.metal, -rev.metal);
  assert.equal(v.currency, -rev.currency);
  assert.equal(attribution(a, { ...b, usdOz: a.usdOz }).metal, 0);
  assert.equal(attribution(a, null), null);
});
test('rates can span a year boundary while excluding releases in the future', async () => {
  const called = [];
  const fresh = await treasury(
    async (url) => {
      called.push(url);
      return url.endsWith('2026') ? dec : top;
    },
    null,
    () => jan,
  );
  assert.equal(called.length, 2);
  const snapshot = rateSnapshot(fresh, jan);
  assert.equal(snapshot.direction, '跌');
  assert.equal(snapshot.changeBp, 18);
  assert.equal(snapshot.date, '2027-01-05');
  assert.equal(snapshot.from, '2026-12-28');
  assert.equal(rateSnapshot(fresh, jan + 2 * DAY), null);
  assert.equal(rateSnapshot(fresh, jan - 1), null);
  const next = await treasury(
    async () => {
      throw Error('cache should cover this period');
    },
    fresh,
    () => jan + HOUR,
  );
  assert.deepEqual(next, fresh);
  const stale = { ...fresh, fetchedAt: jan + 7 * DAY };
  assert.equal(rateSnapshot(stale, stale.fetchedAt), null);
});
test('only rates already published, valid and not backdated can enter the comparison', async () => {
  assert.equal(parseRealRates(top, jan).length, 2);
  const items = parseRealRates(dec + top, jan);
  const revised = { ...items[0], at: jan - 1000, rate: 3.05 };
  const source = combineRates([revised, ...items], jan);
  assert.equal(rateSnapshot(source, jan).direction, '涨');
  assert.equal(
    rateSnapshot(combineRates([...items, { ...revised, rate: 2.88 }], jan), jan)
      .direction,
    '观望',
  );
  assert.equal(combineRates(items.slice(1), jan), null);
  assert.equal(parseRealRates(top.replace('2.81', 'na'), jan).length, 1);
  assert.equal(
    parseRealRates(
      top.replace('2027-01-04T21:00:00Z', '2027-01-06T03:50:00Z'),
      jan,
    ).length,
    1,
  );
  await assert.rejects(() =>
    treasury(
      async () => '<feed/>',
      null,
      () => jan,
    ),
  );
  await assert.rejects(() =>
    treasury(
      async () => {
        throw Error('unavailable');
      },
      null,
      () => jan,
    ),
  );
});
test('live comparisons use identical dates, including flat outcomes, and never score missing records', () => {
  const a = {
    direction: '跌',
    status: '已结算',
    actual: '跌',
    news: { score: -1 },
    yieldSignal: { direction: '涨' },
  };
  const b = {
    ...a,
    direction: '涨',
    actual: '震荡',
    yieldSignal: { direction: '涨' },
  };
  const c = { ...a, news: { score: 0 }, yieldSignal: null };
  const rows = [
    a,
    b,
    c,
    { ...a, direction: '观望' },
    { ...a, status: '缺失到期报价' },
    { ...a, status: '等待' },
  ];
  assert.deepEqual(compareDriver(rows, 'news'), {
    total: 3,
    n: 2,
    hits: 1,
    trendHits: 1,
    agreed: 1,
    agreedHits: 1,
  });
  assert.deepEqual(compareDriver(rows, 'yield'), {
    total: 3,
    n: 2,
    hits: 0,
    trendHits: 1,
    agreed: 1,
    agreedHits: 0,
  });
});
test('RSS source checks separate old headlines, valid titles, unreadable and failed feeds', async (t) => {
  t.mock.method(Date, 'now', () => jan);
  const rss = (at, title) =>
    '<rss><item data-test="1"><title><![CDATA[' +
    title +
    ']]></title><link>https://example.org/title</link><pubDate>' +
    new Date(at).toUTCString() +
    '</pubDate></item></rss>';
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('fxstreet'))
      return new Response(
        rss(jan - HOUR, 'Dollar falls') + rss(jan + 60000, 'Dollar rises'),
      );
    if (url.includes('federalreserve'))
      return new Response(
        rss(jan - 10 * DAY, 'Federal Reserve releases statement'),
      );
    if (url.includes('marketwatch'))
      return new Response(rss(jan, 'Company reports new products'));
    if (url.includes('dj.com')) return new Response('not a feed');
    if (url.includes('actionforex'))
      return new Response(rss(jan, 'Gold moves'));
    if (url.includes('ecb.europa.eu'))
      return new Response(rss(jan - 4 * DAY, 'ECB updates rates'));
    return new Response('no access', { status: 403 });
  });
  const f = await news();
  assert.deepEqual(
    f.sources.map((s) => s.state),
    [
      '近 48 小时无更新',
      '有相关标题',
      '无相关标题',
      '无可读条目',
      '请求失败',
      '有相关标题',
      '近 48 小时无更新',
    ],
  );
  assert.equal(f.availableFeeds, 6);
  assert.equal(f.recent, 3);
  assert.equal(f.items.length, 2);
  assert.equal(f.original.length, 1);
  assert.equal(f.original[0].title, 'Dollar falls');
});
