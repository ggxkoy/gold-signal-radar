import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  VERSION,
  DEFAULTS,
  DAY,
  HOUR,
  newAccount,
  stepAccount,
  forecastMetrics,
} from '../mirror-site/quant-engine.mjs';
import { runUpdate } from '../scripts/update-pages-data.mjs';
import { validateBundle, verifyPaper } from '../scripts/audit-forecasts.mjs';

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'gold-audit-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const base = pathToFileURL(folder + '/');
  const read = async (file) =>
    JSON.parse(await readFile(new URL(file + '.json', base), 'utf8'));
  const write = async (file, data) =>
    writeFile(new URL(file + '.json', base), JSON.stringify(data));
  const monday = Date.UTC(2026, 11, 14, 1),
    points = [];
  let account = newAccount(DEFAULTS, monday);
  const point = (t, p) => ({
    capturedAt: t,
    quoteAt: t - 2000,
    cnyGram: p,
    fxUpdatedAt: t - HOUR,
    usdCny: 6.81,
    usdOz: (p * 31.1034768) / 6.81,
  });
  for (let i = 0; i < 5; i++) {
    const p = point(monday + i * DAY, 800 + i);
    points.push(p);
    account = stepAccount(account, points, p.capturedAt);
  }
  const last = points.at(-1),
    stamp = new Date(last.capturedAt).toISOString();
  const quant = {
    version: VERSION,
    account,
    startedAt: monday,
    updatedAt: last.capturedAt,
    forecasts: [],
  };
  const original = {
    engineVersion: VERSION,
    updatedAt: stamp,
    evaluation: forecastMetrics([]),
    market: { ...last, updatedAt: new Date(last.quoteAt).toISOString() },
    predictions: [],
  };
  await write('history', points);
  await write('quant-state', quant);
  await write('data', original);
  return {
    read,
    write,
    base,
    points,
    original,
    quant,
    monday: monday + 7 * DAY,
  };
}
test('isolated updater works across a release, duplicate, outage, settlement and missed deadline', async (t) => {
  const { base, read, monday, points, quant, original } = await setup(t);
  let now = monday,
    price = 815,
    down = false;
  t.mock.method(Date, 'now', () => now);
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    if (down) throw new Error('offline fixture');
    if (url.includes('treasury.gov')) {
      const items = ['11', '14', '15', '16', '17', '18'].map((day, i) => {
        const date = '2026-12-' + day;
        return (
          '<entry><updated>' +
          date +
          'T21:00:00Z</updated><d:NEW_DATE>' +
          date +
          'T00:00:00</d:NEW_DATE><d:TC_10YEAR>' +
          (2 + i * 0.01).toFixed(2) +
          '</d:TC_10YEAR></entry>'
        );
      });
      return new Response('<feed>' + items.join('') + '</feed>');
    }
    if (url.includes('gold-api'))
      return Response.json({
        price: (price * 31.1034768) / 6.81,
        updatedAt: new Date(now - 1000).toISOString(),
      });
    if (url.includes('er-api'))
      return Response.json({
        rates: { CNY: 6.81 },
        time_last_update_unix: (now - HOUR) / 1000,
      });
    return new Response(
      '<rss><item><title>Dollar falls</title><link>https://example.org/test</link><pubDate>' +
        new Date(now - 30000).toUTCString() +
        '</pubDate></item></rss>',
    );
  });
  const offline = await runUpdate(base, { offline: true });
  assert.equal(offline.offline, true);
  assert.equal(request.mock.callCount(), 0);
  assert.deepEqual(await read('history'), points);
  assert.deepEqual(await read('quant-state'), quant);
  assert.deepEqual(await read('data'), original);
  const launch = await runUpdate(base);
  assert.equal(launch.observations, 6);
  assert.equal(launch.daily, 1);
  const record = await read('quant-state');
  assert.equal(record.daily.rows[0].direction, '涨');
  assert.equal(record.daily.rows[0].news.count, 1);
  assert.equal(record.daily.rows[0].yieldSignal.direction, '跌');
  assert.equal(record.daily.rows[0].yieldSignal.changeBp, 5);
  assert.equal(record.daily.rows[0].status, '等待');
  assert.equal((await runUpdate(base)).observations, 6);
  now += 10000;
  price = 833;
  assert.equal((await runUpdate(base)).observations, 6);
  now += HOUR;
  down = true;
  const failed = await runUpdate(base);
  assert.equal(failed.observations, 6);
  assert.match(failed.marketError, /offline fixture/);
  assert.deepEqual((await read('quant-state')).daily, record.daily);
  assert.deepEqual((await read('quant-state')).account, record.account);
  down = false;
  now = monday + DAY;
  price = 820;
  assert.equal((await runUpdate(base)).daily, 2);
  const result = await read('quant-state');
  assert.equal(result.daily.rows[0].correct, true);
  assert.equal(result.daily.rows[0].status, '已结算');
  assert.deepEqual(
    result.daily.rows[0].yieldSignal,
    record.daily.rows[0].yieldSignal,
  );
  assert.equal(result.daily.rows[1].status, '等待');
  now = monday + 2 * DAY + 10 * HOUR;
  down = true;
  assert.equal((await runUpdate(base)).observations, 7);
  const expired = await read('quant-state'),
    data = await read('data');
  assert.equal(expired.daily.rows[1].status, '缺失到期报价');
  assert.equal(data.dailyEvaluation.hits, 1);
  assert.equal(data.dailyEvaluation.missing, 1);
  assert.equal(data.dailyEvaluation.settled, 1);
  validateBundle(data, await read('history'), expired);
  verifyPaper(await read('history'), expired);
});
test('an inconsistent ledger fails before any requests or writes', async (t) => {
  const { base, read, write, original, quant } = await setup(t);
  const stale = { ...original, historySize: 777 };
  await write('data', stale);
  const request = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('must not call network');
  });
  await assert.rejects(() => runUpdate(base), /版本不一致/);
  assert.equal(request.mock.callCount(), 0);
  assert.deepEqual(await read('data'), stale);
  assert.deepEqual(await read('quant-state'), quant);
});
