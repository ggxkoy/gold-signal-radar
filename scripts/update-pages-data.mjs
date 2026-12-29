import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { advanceDaily, dailyStats } from '../mirror-site/daily.mjs';
import { fetchMarket, newer } from '../mirror-site/market.mjs';
import { treasury } from './treasury.mjs';
import { rateSnapshot } from '../mirror-site/drivers.mjs';
import {
  checkAppend,
  validateBundle,
  verifyPaper,
} from './audit-forecasts.mjs';
import {
  VERSION,
  DAY,
  pointsOf,
  isFresh,
  stepAccount,
  advanceForecasts,
  forecastMetrics,
  auditLegacy,
} from '../mirror-site/quant-engine.mjs';
import { newsSnapshot } from '../mirror-site/news.mjs';

async function request(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'GoldSignalRadar/2.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}
async function market(cached) {
  return fetchMarket((url) => request(url).then((r) => r.json()), cached);
}
const FEEDS = [
  ['Federal Reserve', 'https://www.federalreserve.gov/feeds/press_all.xml'],
  ['FXStreet', 'https://www.fxstreet.com/rss/news'],
  ['MarketWatch', 'https://www.marketwatch.com/rss/topstories'],
  ['WSJ Markets', 'https://feeds.a.dj.com/rss/RSSMarketsMain.xml'],
  ['Investing.com', 'https://www.investing.com/rss/news_285.rss'],
  ['ActionForex.com', 'https://www.actionforex.com/feed/'],
  ['ECB', 'https://www.ecb.europa.eu/rss/press.html'],
];
const q1Sources = new Set([
  'Federal Reserve',
  'FXStreet',
  'MarketWatch',
  'WSJ Markets',
  'Investing.com',
]);
const relevant =
  /\b(?:gold|bullion|xau|fed|dollar|inflation|war|recession)\b|federal reserve|rate cut|rate hike|interest rate|yields?|central bank|geopolit|conflict|sanction|黄金|美联储|利率|美元|央行/iu;
const decode = (x) =>
  x
    .replaceAll('<![CDATA[', '')
    .replaceAll(']]>', '')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (match, s) => {
      const n = parseInt(
        s.startsWith('x') ? s.slice(1) : s,
        s.startsWith('x') ? 16 : 10,
      );
      return n <= 0x10ffff ? String.fromCodePoint(n) : match;
    });
const tag = (s, t) =>
  decode(
    s
      .match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${t}>`, 'i'))?.[1]
      ?.trim() || '',
  );
export async function news() {
  const fetched = await Promise.allSettled(
    FEEDS.map(async ([source, url]) => {
      const xml = await (await request(url)).text();
      return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(
        (m) => ({
          title: tag(m[1], 'title').replace(/<[^>]+>/g, ''),
          link: tag(m[1], 'link'),
          publishedAt: tag(m[1], 'pubDate') || tag(m[1], 'updated'),
          source,
        }),
      );
    }),
  );
  const now = Date.now();
  const sources = fetched.map((entry, i) => {
    const source = FEEDS[i][0];
    if (entry.status === 'rejected')
      return {
        source,
        state: '请求失败',
        latest: null,
        recent: 0,
        relevant: 0,
      };
    const valid = entry.value.filter(
      (x) =>
        x.title &&
        /^https?:\/\//i.test(x.link) &&
        Number.isFinite(Date.parse(x.publishedAt)) &&
        Date.parse(x.publishedAt) <= now,
    );
    const latest = valid.length
      ? Math.max(...valid.map((x) => Date.parse(x.publishedAt)))
      : null;
    const recent = valid.filter(
      (x) => now - Date.parse(x.publishedAt) <= 2 * DAY,
    );
    const n = recent.filter((x) => relevant.test(x.title)).length;
    return {
      source,
      state:
        latest == null
          ? '无可读条目'
          : !recent.length
            ? '近 48 小时无更新'
            : !n
              ? '无相关标题'
              : '有相关标题',
      latest,
      recent: recent.length,
      relevant: n,
    };
  });
  const seen = new Set(),
    items = fetched
      .flatMap((x) => (x.status === 'fulfilled' ? x.value : []))
      .filter((x) => {
        const t = Date.parse(x.publishedAt),
          key = x.title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        if (
          !/^https?:\/\//i.test(x.link) ||
          !relevant.test(x.title) ||
          !Number.isFinite(t) ||
          now - t > 2 * DAY ||
          t > now ||
          seen.has(key)
        )
          return false;
        seen.add(key);
        x.publishedAt = new Date(t).toISOString();
        return true;
      })
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return {
    items: items.slice(0, 40),
    original: items.filter((item) => q1Sources.has(item.source)).slice(0, 24),
    sources,
    recent: sources.filter((x) => x.recent > 0).length,
    availableFeeds: fetched.filter((x) => x.status === 'fulfilled').length,
    totalFeeds: FEEDS.length,
  };
}

export async function runUpdate(base, { offline = false } = {}) {
  const read = async (name) =>
    JSON.parse(await readFile(new URL(name, base), 'utf8'));
  async function save(name, data) {
    const dest = new URL(name, base),
      temp = new URL(`${name}.tmp`, base);
    await writeFile(temp, `${JSON.stringify(data)}\n`);
    await rename(temp, dest);
  }
  const old = await read('data.json');
  let history = await read('history.json');
  const state = await read('quant-state.json');
  validateBundle(old, history, state);
  if (offline) {
    verifyPaper(history, state);
    return {
      offline: true,
      observations: history.length,
      forecasts: state.forecasts.length,
      paperTrades: state.account.trades.length,
      daily: state.daily?.rows.length ?? 0,
    };
  }
  const previous = { data: old, history: history.slice(), quant: state };
  const [quote, press, yields] = await Promise.allSettled([
    market(old.market),
    news(),
    treasury((url) => request(url).then((r) => r.text()), old.realYields),
  ]);
  const rates =
    yields.status === 'fulfilled' ? yields.value : (old.realYields ?? null);
  const current =
    quote.status === 'fulfilled' ? newer(old.market, quote.value) : old.market;
  const marketError = quote.status === 'rejected' ? String(quote.reason) : null;
  const feed =
    press.status === 'fulfilled'
      ? press.value
      : { items: old.items || [], availableFeeds: 0, totalFeeds: FEEDS.length };
  const now = Date.now();
  if (!current) throw new Error('No market data available');
  const fresh = isFresh(
    { cnyGram: current.cnyGram, quoteAt: Date.parse(current.updatedAt) },
    now,
  );
  const quoteAt = Date.parse(current.updatedAt);
  const received =
    fresh &&
    !marketError &&
    current === quote.value &&
    quoteAt > (history.at(-1)?.quoteAt ?? 0) &&
    Math.floor(now / 60000) >
      Math.floor((history.at(-1)?.capturedAt ?? 0) / 60000)
      ? {
          capturedAt: now,
          quoteAt,
          cnyGram: current.cnyGram,
          usdOz: current.usdOz,
          usdCny: current.usdCny,
          fxUpdatedAt: current.fxUpdatedAt,
        }
      : null;
  if (received) history.push(received);
  history = pointsOf(history);
  const quant = structuredClone(state);
  if (quant.version !== VERSION)
    throw new Error(
      'Strategy version changed: explicitly migrate account before running',
    );
  if (received && history.at(-1)?.capturedAt === now)
    quant.forecasts = advanceForecasts(
      quant.forecasts,
      history,
      feed.original ??
        feed.items.filter((item) => q1Sources.has(item.source)).slice(0, 24),
      now,
    );
  const postStart = history.filter((p) => p.capturedAt >= quant.startedAt);
  if (postStart.length && received)
    quant.account = stepAccount(quant.account, history, now);
  quant.updatedAt = now;
  const snapshot = newsSnapshot(feed.items, now);
  quant.daily = advanceDaily(quant.daily, history, now, received, snapshot);
  const call = quant.daily.rows.at(-1);
  if (call?.at === now && received) {
    call.yieldSignal = rateSnapshot(rates, now);
    call.news.rule = snapshot.rule;
  }
  const output = {
    ...old,
    updatedAt: new Date(now).toISOString(),
    market: current,
    realYields: rates,
    yieldUnavailable: yields.status !== 'fulfilled',
    priceHistory: history.filter((p) => now - p.capturedAt < 7 * DAY),
    items: feed.items,
    legacyAudit: auditLegacy(old.predictions || []),
    evaluation: forecastMetrics(quant.forecasts),
    feedHealth: {
      available: feed.availableFeeds,
      total: feed.totalFeeds,
      matched: snapshot.items.length,
      rule: snapshot.rule,
      recent: feed.recent ?? 0,
      sources: feed.sources ?? [],
    },
    dataHealth: { fresh, marketError, quoteAt: Date.parse(current.updatedAt) },
    engineVersion: VERSION,
  };
  output.dailyEvaluation = quant.daily ? dailyStats(quant.daily.rows) : null;
  output.historySize = history.length;
  checkAppend(previous, history, quant, output);
  validateBundle(output, history, quant);
  verifyPaper(history, quant);
  await save('history.json', history);
  await save('quant-state.json', quant);
  await save('data.json', output);
  return {
    observations: history.length,
    fresh,
    marketError,
    forecasts: quant.forecasts.length,
    paperTrades: quant.account.trades.length,
    offline,
    daily: quant.daily.rows.length,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = await runUpdate(new URL('../mirror-site/', import.meta.url), {
    offline: process.argv.includes('--offline'),
  });
  console.log(JSON.stringify(result));
}
