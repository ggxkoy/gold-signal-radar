import {
  DEFAULTS,
  VERSION,
  HOUR,
  DAY,
  entrySignal,
  replay,
  forecastMetrics,
  auditLegacy,
  isFresh,
} from './quant-engine.mjs';
import { MODEL, auditPaper, q1Diagnostics } from './daily.mjs';
import { analyseNews, newsSnapshot } from './news.mjs';
import {
  checkBundle,
  renderDaily,
  renderStress,
  tickDaily,
  bindBankInputs,
} from './daily-view.mjs?v=q2.4';
import { fetchMarket, newer, validFX } from './market.mjs';

const $ = (id) => document.getElementById(id);
const money = (n) =>
  Number.isFinite(n)
    ? `${n < 0 ? '-' : ''}¥${Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '—';
const pct = (n) => (Number.isFinite(n) ? `${(n * 100).toFixed(2)}%` : '待积累');
const time = (t) =>
  Number.isFinite(Number(t))
    ? new Date(Number(t)).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—';
const text = (id, value) => {
  $(id).textContent = value;
};
let data = null,
  history = [],
  quant = null,
  liveMarket = null,
  busy = false,
  unavailable = false,
  priceBusy = false,
  fxRetry = 0;
function row(tbody, cells) {
  const tr = document.createElement('tr');
  for (const cell of cells) {
    const td = document.createElement('td');
    td.textContent = String(cell);
    tr.append(td);
  }
  tbody.append(tr);
}
function empty(tbody, label, count = 5) {
  tbody.replaceChildren();
  const tr = document.createElement('tr'),
    td = document.createElement('td');
  td.colSpan = count;
  td.className = 'empty';
  td.textContent = label;
  tr.append(td);
  tbody.append(tr);
}
function tone(id, n) {
  $(id).className = n > 0 ? 'up' : n < 0 ? 'down' : '';
}
function marketView() {
  if (!data) return;
  const now = Date.now(),
    m = newer(data.market, liveMarket),
    quoteAt = Date.parse(m.updatedAt);
  const fresh =
    isFresh({ cnyGram: m.cnyGram, quoteAt }, now) &&
    quoteAt <= now &&
    validFX(m, now);
  text(
    'priceSource',
    !fresh ? '已过期' : m === liveMarket ? '页面报价' : '后台快照',
  );
  text('cnyPrice', money(m.cnyGram));
  text(
    'priceDetail',
    `$${m.usdOz.toFixed(2)}/盎司 · USD/CNY ${m.usdCny.toFixed(4)}`,
  );
  text('priceTimes', `金价 ${time(quoteAt)} · 汇率 ${time(m.fxUpdatedAt)}`);
  const diff = m.cnyGram - DEFAULTS.buyBelow;
  text(
    'thresholdDistance',
    `较 ¥930 关注线${diff < 0 ? '低' : diff > 0 ? '高' : ''} ${money(Math.abs(diff))}/克`,
  );
  if (unavailable) return;
  const last = history.at(-1),
    delayed =
      !isFresh(last, now) ||
      !validFX(data.market, now) ||
      !!data.dataHealth?.marketError;
  text(
    'notice',
    !fresh
      ? '金价或汇率已过期，以下保留上次记录。请勿按旧价格交易。'
      : delayed
        ? `后台最近报价 ${time(last?.quoteAt)}。页面现价只供参考，预测和模拟账户等后台更新。`
        : `后台报价 ${time(last?.quoteAt)}。日间首价用于预测，页面刷新不会改变当天判断。`,
  );
  const s = delayed
    ? { action: '暂停', reason: '等待后台采集到新报价。' }
    : entrySignal(history, DEFAULTS, now);
  const position = quant?.account?.position;
  text(
    'decisionTitle',
    s.action === '暂停' ? s.action : position ? '模拟持仓观察' : s.action,
  );
  text('signalStatus', s.ready ? '规则条件检查' : '数据条件不足');
  text(
    'decisionReason',
    position
      ? `模拟持仓 ${position.grams.toFixed(3)} 克；止损 ${money(position.stop)}，止盈 ${money(position.take)}/克。`
      : s.reason,
  );
  $('entryChecks').replaceChildren();
  for (const c of s.checks || []) {
    const li = document.createElement('li'),
      icon = document.createElement('span'),
      label = document.createElement('span');
    icon.textContent = c.ok ? '✓' : '○';
    icon.className = c.ok ? 'up' : 'meta';
    label.textContent = c.label;
    li.append(icon, label);
    $('entryChecks').append(li);
  }
}
function paperView() {
  const a = quant.account,
    c = a.config,
    equity = a.equity ?? c.capital;
  const audit = auditPaper(a, history);
  text(
    'paperCompare',
    `同一时段，模拟净损益 ${money(audit.pnl)}（${audit.wins} 胜 ${audit.losses} 负）。25% 仓位买入持有 ${pct(audit.hold)}，现金不计息为 0%。`,
  );
  text(
    'thresholdAudit',
    `账户启动后，${audit.total} 次报价有 ${audit.below} 次低于 ¥${c.buyBelow}。只做多，无杠杆。关注线不能单独确认底部。`,
  );
  text(
    'paperStart',
    `始于北京时间 ${time(a.startedAt)} · 最近运行 ${time(quant.updatedAt)}`,
  );
  text('paperEquity', money(equity));
  text('paperCapital', `初始 ${money(c.capital)} · 现金 ${money(a.cash)}`);
  text('paperReturn', pct(equity / c.capital - 1));
  tone('paperReturn', equity / c.capital - 1);
  text('paperFees', `累计手续费 ${money(a.fees)}；滑点计入成交价`);
  text('paperDrawdown', pct(a.maxDrawdown));
  text('paperTrades', a.trades.length);
  text(
    'paperWinRate',
    a.trades.length
      ? `胜率 ${pct(a.trades.filter((t) => t.pnl > 0).length / a.trades.length)}`
      : '尚无完整买卖',
  );
  text(
    'paperPosition',
    a.position ? '模拟持仓' : a.pending ? '待下一报价成交' : '持有现金',
  );
  text(
    'positionDetail',
    a.position
      ? `入场 ${money(a.position.entryPrice)}/克 · ${a.position.grams.toFixed(3)}克 · 止损 ${money(a.position.stop)} · 止盈 ${money(a.position.take)}`
      : a.pending
        ? `已在 ${time(a.pending.at)} 记录入场意向，等待下一有效报价；超过6小时取消。`
        : '当前无仓位。低于930本身只触发关注，满足反弹条件后才模拟买入。',
  );
  const body = $('paperLedger');
  body.replaceChildren();
  const events = a.events.slice(-6).reverse();
  if (!events.length) empty(body, '暂无模拟成交，等待满足入场条件');
  else
    events.forEach((e) =>
      row(body, [
        time(e.at),
        e.side,
        money(e.price),
        e.grams?.toFixed(3) || '—',
        e.reason,
      ]),
    );
}
function configFromForm() {
  return {
    ...DEFAULTS,
    capital: Number($('capital').value),
    buyBelow: Number($('buyBelow').value),
    fee: Number($('fee').value) / 100,
    slippage: Number($('slippage').value) / 100,
  };
}
function chart(result, c) {
  const svg = $('equityChart');
  svg.replaceChildren();
  if (!result.curve.length) return;
  const start = history[0],
    end = history.at(-1),
    ratio = ((1 - c.fee) * (1 - c.slippage)) / ((1 + c.slippage) * (1 + c.fee));
  const base = history.map((p) => ({
    at: p.capturedAt,
    equity:
      c.capital *
      (1 -
        c.maxAllocation +
        ((c.maxAllocation * p.cnyGram) / start.cnyGram) * ratio),
  }));
  const values = [...result.curve, ...base].map((x) => x.equity),
    min = Math.min(...values) * 0.999,
    max = Math.max(...values) * 1.001;
  const coords = (p) =>
    `${(65 + ((p.at - start.capturedAt) / Math.max(1, end.capturedAt - start.capturedAt)) * 920).toFixed(2)},${(200 - ((p.equity - min) / (max - min)) * 175).toFixed(2)}`;
  const ns = 'http://www.w3.org/2000/svg';
  for (const y of [min, (max + min) / 2, max]) {
    const sy = 200 - ((y - min) / (max - min)) * 175,
      line = document.createElementNS(ns, 'line'),
      label = document.createElementNS(ns, 'text');
    line.setAttribute('x1', '65');
    line.setAttribute('x2', '990');
    line.setAttribute('y1', sy);
    line.setAttribute('y2', sy);
    line.setAttribute('stroke', '#423e33');
    label.setAttribute('x', '0');
    label.setAttribute('y', sy + 5);
    label.setAttribute('fill', '#b5aea0');
    label.setAttribute('font-size', '13');
    label.textContent = y.toFixed(0);
    svg.append(line, label);
  }
  for (const [series, color] of [
    [base, '#83a5b1'],
    [result.curve, '#d9b55d'],
  ]) {
    const path = document.createElementNS(ns, 'polyline');
    path.setAttribute('points', series.map(coords).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', '2.5');
    svg.append(path);
  }
  text(
    'chartDates',
    `${time(start.capturedAt)} 至 ${time(end.capturedAt)}（北京时间）`,
  );
}
function replayView() {
  if (!history.length) return;
  try {
    const c = configFromForm(),
      r = replay(history, c),
      gaps = history
        .slice(1)
        .map((p, i) => p.capturedAt - history[i].capturedAt)
        .sort((a, b) => a - b);
    text(
      'historyQuality',
      `${r.spanDays.toFixed(1)}天 · ${r.samples}个真实快照 · 采样间隔中位约${Math.round((gaps[Math.floor(gaps.length / 2)] || 0) / 60000)}分钟。仅可做稀疏报价回放，不适用于日内高频交易。`,
    );
    text('replayReturn', pct(r.returnPct));
    tone('replayReturn', r.returnPct);
    text('replayCost', `手续费 ${money(r.fees)} · 未平仓按预计卖出成本估值`);
    text('benchmark', pct(r.benchmarkReturn));
    text('replayDrawdown', pct(r.maxDrawdown));
    text('replayTrades', `${r.tradeCount} 笔`);
    text(
      'replayWinRate',
      r.winRate === null ? '尚无完整买卖' : `胜率 ${pct(r.winRate)}`,
    );
    text(
      'replayVerdict',
      `${r.tradeCount < 20 ? '交易样本不足20笔，目前不能证明策略有效。' : '这是探索性历史回放，不是独立样本外验证。'} ${r.returnPct > r.benchmarkReturn ? '本段净收益高于25%仓位持有基线。' : '本段净收益未超过25%仓位持有基线。'} 反复修改参数会产生过拟合；自动模拟账户继续使用固定Q1参数。`,
    );
    chart(r, c);
    const body = $('replayLedger');
    body.replaceChildren();
    if (!r.trades.length)
      empty(body, '这段历史未完成交易；不会为显示收益而放宽规则');
    else
      r.trades
        .slice(-8)
        .reverse()
        .forEach((t) =>
          row(body, [
            `${time(t.at)} / ${time(t.exitAt)}`,
            money(t.entryPrice),
            money(t.exitPrice),
            money(t.pnl),
            t.reason,
          ]),
        );
  } catch (e) {
    text('replayVerdict', `参数不合法，无法回放：${e.message}`);
  }
}
function forecastView() {
  const m = forecastMetrics(quant.forecasts),
    a = auditLegacy(data.predictions || []);
  const z = q1Diagnostics(quant.forecasts);
  text(
    'newsDiagnostics',
    `${z.total} 次观察中，${z.noNews} 次没有有效新闻，${z.many} 次有至少两个有效来源，${z.gaps} 次价格样本不足。原因可能重叠。`,
  );
  text('forecastAccuracy', pct(m.accuracy));
  text('forecastSamples', `${m.effective}个有效方向样本，${m.neutral}个震荡`);
  text('forecastAll', pct(m.allOutcomeAccuracy));
  text('forecastCoverage', pct(m.coverage));
  text('forecastMade', `${m.made}次出手 / ${m.observations}次观察`);
  text('forecastExpired', m.expired);
  text(
    'forecastStatus',
    !m.made
      ? 'Q1 尚未给出涨跌判断，无法估算命中率。'
      : `Q1 固定规则 · ${m.effective < 30 ? '少于30个有效样本，尚未证明预测优势。' : '继续观察独立样本，不能用命中率代替收益。'} 同一批涨跌样本始终猜涨会命中 ${pct(m.alwaysUpAccuracy)}。`,
  );
  text(
    'legacyAudit',
    `旧版原始命中 ${a.hits}/${a.directional}（${pct(a.rawAccuracy)}）；其中${a.late}个有效样本晚于到期1小时，统计含重复行情区间，不能视为独立的24小时验证。旧数据原样保留，不并入Q1。`,
  );
  const box = $('forecastLedger');
  box.replaceChildren();
  for (const f of quant.forecasts.slice(-5).reverse()) {
    const div = document.createElement('div');
    div.className = 'ledger-row';
    div.textContent = `${time(f.at)} · ${f.direction} · ${f.status}${f.actual ? ` · 实际${f.actual}（${f.move.toFixed(2)}元/克）` : ''} · ${f.reasons.join('；')}`;
    box.append(div);
  }
}
function newsView() {
  const snapshot = newsSnapshot(data.items, Date.now()),
    positive = snapshot.items.filter((x) => x.score > 0).length,
    negative = snapshot.items.filter((x) => x.score < 0).length;
  text(
    'sentimentLabel',
    !snapshot.items.length
      ? '信息不足'
      : snapshot.score > 0
        ? '新闻偏多'
        : snapshot.score < 0
          ? '新闻偏空'
          : '新闻分歧',
  );
  text('sentimentDrivers', `明确利多 ${positive} 条 · 明确利空 ${negative} 条`);
  text(
    'newsCoverage',
    `过去24小时去重后 ${snapshot.items.length} 条有效新闻，来自 ${snapshot.sources} 个来源。`,
  );
  text('dataTime', `后台采集 ${time(Date.parse(data.updatedAt))}`);
  const health = data.feedHealth;
  text(
    'feedSummary',
    health?.sources?.length
      ? `上次采集 · ${health.recent}/${health.total} 个来源近 48 小时有更新`
      : '等待新闻源检查',
  );
  const details = $('feedDetails');
  details.replaceChildren();
  for (const feed of health?.sources ?? []) {
    const line = document.createElement('p');
    const latest = feed.latest
      ? new Date(feed.latest + 8 * HOUR).toISOString().slice(0, 10)
      : '';
    line.textContent = [feed.source, feed.state, latest]
      .filter(Boolean)
      .join(' · ');
    details.append(line);
  }
  const box = $('newsList');
  box.replaceChildren();
  $('extraNews').replaceChildren();
  for (const n of data.items) {
    if (!/^https?:\/\//i.test(n.link)) continue;
    const a = document.createElement('a'),
      badge = document.createElement('span'),
      title = document.createElement('h3'),
      meta = document.createElement('div');
    a.className = 'news-card';
    a.href = n.link;
    a.target = '_blank';
    a.rel = 'noreferrer';
    badge.className = 'pill';
    badge.textContent = analyseNews(n.title).direction;
    title.textContent = n.title;
    meta.className = 'news-meta';
    meta.textContent = `${n.source} · ${time(Date.parse(n.publishedAt))}`;
    a.append(badge, title, meta);
    if (box.childElementCount < 8) box.append(a);
    else $('extraNews').append(a);
  }
  if (!box.children.length) box.textContent = '暂无近期有效新闻。';
  $('moreNews').hidden = !$('extraNews').childElementCount;
}
function inputView() {
  const value = $('newsInput').value,
    r = analyseNews(value);
  text('newsSignal', value ? `规则判断：${r.direction}` : '未输入新闻');
  $('factors').replaceChildren();
  for (const h of r.hits) {
    const div = document.createElement('div');
    div.className = 'ledger-row';
    div.textContent = `${h.label} · ${h.sign > 0 ? '利多' : '利空'}`;
    $('factors').append(div);
  }
}
async function get(url) {
  const r = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function refreshData() {
  if (busy) return;
  busy = true;
  $('refresh').disabled = true;
  try {
    const stamp = Date.now();
    const [d, h, q] = await Promise.all(
      ['data.json', 'history.json', 'quant-state.json'].map((x) =>
        get(`${x}?t=${stamp}`),
      ),
    );
    checkBundle(d, h, q);
    if (q.updatedAt < (quant?.updatedAt ?? 0))
      throw new Error('后台记录尚未同步');
    const changed = q.updatedAt !== quant?.updatedAt || unavailable;
    data = d;
    history = h;
    quant = q;
    unavailable = false;
    text('engineVersion', MODEL + ' / ' + VERSION);
    marketView();
    newsView();
    if (changed) {
      renderDaily(history, quant, Date.now(), data);
      paperView();
      replayView();
      forecastView();
    } else tickDaily(Date.now());
  } catch (e) {
    unavailable = true;
    text(
      'notice',
      `本次同步失败（${e.message}）。${data ? '只显示上次记录。' : '请稍后刷新。'}`,
    );
    text('decisionTitle', '暂停');
    text('decisionReason', '等待行情与账户数据恢复');
    text('signalStatus', '暂停');
    $('entryChecks').replaceChildren();
    text('dailyDirection', '同步暂停');
    text('dailyMode', '等待更新');
    text('dailyTarget', '');
    text('dailyCaution', '无法核对最新记录，暂停显示方向。');
  } finally {
    busy = false;
    $('refresh').disabled = false;
  }
}
async function refreshPrice() {
  if (!data || priceBusy) return;
  priceBusy = true;
  const cached =
    liveMarket?.fxUpdatedAt > data.market.fxUpdatedAt
      ? liveMarket
      : data.market;
  try {
    const result = await fetchMarket(get, cached, Date.now() >= fxRetry);
    if (
      result.fxUpdatedAt === cached.fxUpdatedAt &&
      Date.now() - cached.fxUpdatedAt >= DAY
    )
      fxRetry = Date.now() + HOUR;
    liveMarket = newer(liveMarket, result);
  } catch {
    if (!validFX(cached, Date.now())) fxRetry = Date.now() + HOUR;
  } finally {
    priceBusy = false;
    marketView();
  }
}
async function refresh() {
  await refreshData();
  await refreshPrice();
}
$('refresh').addEventListener('click', refresh);
$('replayForm').addEventListener('submit', (event) => {
  event.preventDefault();
  replayView();
});
$('newsInput').addEventListener('input', inputView);
bindBankInputs();
let studyStatus = 'idle';
$('externalTest').addEventListener('toggle', async () => {
  if (!$('externalTest').open || studyStatus !== 'idle') return;
  studyStatus = 'loading';
  try {
    renderStress(await get('nbp-study.json?v=q2.4'));
    studyStatus = 'ready';
  } catch {
    text(
      'stressResult',
      '外部日价检验暂时无法读取，收起后可重试。雷达成绩不受影响。',
    );
    studyStatus = 'idle';
  }
});
void refresh();
setInterval(() => {
  if (!document.hidden) void refresh();
}, 120000);
setInterval(() => {
  marketView();
  if (!unavailable) tickDaily(Date.now());
}, 60000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    marketView();
    if (!unavailable) tickDaily(Date.now());
    void refresh();
  }
});
