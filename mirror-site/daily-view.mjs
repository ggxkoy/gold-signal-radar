import { DAY, HOUR, VERSION } from './quant-engine.mjs';
import { attribution, rateSnapshot, compareDriver } from './drivers.mjs';
import { missedMove, missedMoves } from './outcomes.mjs';
import {
  MODEL,
  CLASSES,
  MOVE,
  dailyStats,
  replayDaily,
  dayOf,
  dateKey,
  windowEnd,
  sampling,
  probabilityScores,
  isWeekday,
  longEvidence,
  bankBreakEven,
} from './daily.mjs';

const el = (id) => document.getElementById(id);
const set = (id, t) => {
  el(id).textContent = t;
};
const fmt = (t) =>
  new Date(t + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');
const short = (t) => fmt(t).slice(5);
const md = (d) => dateKey(d).slice(5);
const rate = (v) => (Number.isFinite(v) ? (100 * v).toFixed(1) + '%' : '—');
const yuan = (n) => '¥' + n.toFixed(2);
const diff = (n) => (n > 0 ? '+' : '') + n.toFixed(2);
const hint = (n) => (n === 0 ? '无样本' : n + ' 次');
const item = (tag, label, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.textContent = label;
  return e;
};

export function checkBundle(d, h, q) {
  if (
    !d ||
    !Array.isArray(h) ||
    !q ||
    d.engineVersion !== VERSION ||
    q.version !== VERSION ||
    (q.daily &&
      (q.daily.model !== MODEL ||
        !Array.isArray(q.daily.rows) ||
        !Number.isFinite(q.daily.startedAt))) ||
    q.updatedAt !== Date.parse(d.updatedAt) ||
    (d.historySize != null && d.historySize !== h.length) ||
    (d.dailyEvaluation &&
      (!q.daily || d.dailyEvaluation.observations !== q.daily.rows.length)) ||
    (q.account?.lastAt && h.at(-1)?.capturedAt !== q.account.lastAt)
  )
    throw new Error('页面和记录版本不一致');
}
export function splitHistory(h, q) {
  const live = q.daily?.rows ?? [],
    start = q.daily?.startedAt ?? null;
  const all = replayDaily(h, q.updatedAt);
  const trial = all.filter((r) => start === null || r.at < start);
  return { live, trial, all, start, asOf: q.updatedAt };
}
export function forecastLabel(row, now, live) {
  if (!row) return '等待首次观察';
  if (row.status !== '等待')
    return row.status === '已结算' ? '上次已核对' : '上次缺报价';
  if (now >= windowEnd(row.target)) return '等待后台核对';
  if (!live) return '历史试算';
  return row.direction === '观望' ? '观望' : '偏' + row.direction;
}
function outlook(view, now) {
  const saved = view.live.length > 0;
  const r = view.live.at(-1) ?? view.trial.at(-1);
  const title = forecastLabel(r, now, saved);
  set(
    'dailyMode',
    saved ? 'Q2 · 已记录' : r ? '未计入上线成绩' : 'Q2 · 等待采集',
  );
  set('dailyDirection', title);
  el('dailyDirection').className =
    title === '偏涨' ? 'up' : title === '偏跌' ? 'down' : '';
  el('evidence').hidden = true;
  if (!r) {
    set('dailyTarget', '');
    set('dailyRange', '');
    set('dailyWhy', '等待周一至周五 08:00–18:00 的首笔有效报价。');
    set('dailyCaution', '缺少有效观察，暂不给出判断。');
    return;
  }
  const active = r.status === '等待' && now < windowEnd(r.target);
  const action = r.direction === '观望' ? '观望' : '偏' + r.direction;
  const first = short(r.at) + ' · ' + yuan(r.entry);
  set(
    'dailyTarget',
    active
      ? (saved ? '' : action + ' · ') + md(r.target) + ' 核对'
      : md(r.day) + ' 记录 · ' + action,
  );
  const details =
    r.change == null
      ? '近 10 天仅有 ' + r.count + ' 次在先观察，需 5 次。'
      : '相对 ' +
        md(dayOf(r.anchorAt)) +
        ' 变化 ' +
        diff(r.change) +
        ' 元/克，' +
        (r.entry > r.mean ? '高于' : r.entry === r.mean ? '等于' : '低于') +
        '近 5 次均价 ' +
        yuan(r.mean) +
        '。' +
        (r.reason === '均价分歧'
          ? '趋势与均价不一致。'
          : r.reason === '变化不足'
            ? '未达到 3.8 元门槛。'
            : '');
  set('dailyWhy', first + ' 起算。' + details);
  set(
    'dailyRange',
    r.status === '已结算'
      ? '核对于 ' +
          short(r.exitAt) +
          '，实际' +
          r.actual +
          '（' +
          diff(r.move) +
          ' 元/克）'
      : r.status !== '等待'
        ? '错过核对窗口，保留缺失记录。'
        : md(r.target) +
          ' 08:00–18:00 首笔折算价，涨 ≥ ' +
          yuan(r.entry + MOVE) +
          '，跌 ≤ ' +
          yuan(r.entry - MOVE) +
          '。',
  );
  const { similar, counts } = r.distribution;
  if (similar && r.reason !== '样本不足') {
    el('evidence').hidden = false;
    set('evidenceTitle', '此前同样' + action + '的 ' + similar + ' 次');
    const bars = el('outcomes'),
      labels = el('outcomeLabels');
    bars.replaceChildren();
    labels.replaceChildren();
    counts.forEach((count, i) => {
      const kind = ['rise', 'flat', 'fall'][i],
        bar = item('span', '', kind);
      bar.style.width = (100 * count) / similar + '%';
      bars.append(bar);
      labels.append(item('span', CLASSES[i] + ' ' + count + ' 次', kind));
    });
  }
  const summary = dailyStats(view.live);
  set(
    'dailyCaution',
    (!saved
      ? '本条为回放，未提前发布。'
      : !active
        ? '等待下次有效观察。'
        : '') +
      (summary.settled < 30
        ? '上线样本不足，暂不评定置信度。'
        : '置信度未经独立验证，请参照上线成绩。') +
      '不触发交易。',
  );
}
function chart(rows) {
  const svg = el('priceChart');
  svg.replaceChildren();
  const recent = rows.slice(-20);
  svg.parentNode.hidden = recent.length < 2;
  if (recent.length < 2) return;
  const prices = recent.map((x) => x.entry),
    lo = Math.min(...prices),
    hi = Math.max(...prices);
  const px = (r) =>
    5 + (350 * (r.day - recent[0].day)) / (recent.at(-1).day - recent[0].day);
  const py = (r) => (hi === lo ? 40 : 70 - (60 * (r.entry - lo)) / (hi - lo));
  const add = (tag, props) => {
    const v = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, val] of Object.entries(props))
      v.setAttribute(k, String(val));
    svg.append(v);
    return v;
  };
  for (const y of [10, 40, 70])
    add('line', { x1: 0, x2: 360, y1: y, y2: y, stroke: '#fff3ce30' });
  add('polyline', {
    points: recent.map((r) => [px(r), py(r)].join(',')).join(' '),
    fill: 'none',
    stroke: '#ffe8a8',
    'stroke-width': 2.25,
    'stroke-linejoin': 'round',
  });
  recent.forEach((r, i) => {
    const dot = add('circle', {
      cx: px(r),
      cy: py(r),
      r: i === recent.length - 1 ? 4 : 2.3,
      fill: '#ffe8a8',
    });
    const title = document.createElementNS(svg.namespaceURI, 'title');
    title.textContent = short(r.at) + ' ' + yuan(r.entry);
    dot.append(title);
  });
  set(
    'priceDates',
    md(recent[0].day) +
      ' 至 ' +
      md(recent.at(-1).day) +
      ' · ' +
      recent.length +
      ' 次首价 · ' +
      lo.toFixed(2) +
      '–' +
      hi.toFixed(2),
  );
}
export function verdict(stats) {
  if (!stats.settled) return '还没有可核对的方向预测，命中率暂缺。';
  if (!stats.effective) return '已核对的预测全部遇到震荡，还无法比较涨跌方向。';
  const sign = stats.up >= stats.down ? '涨' : '跌',
    best = Math.max(stats.up, stats.down);
  return (
    '实际有涨跌的 ' +
    stats.effective +
    ' 次里，Q2 中了 ' +
    stats.hits +
    ' 次，始终猜' +
    sign +
    '中了 ' +
    best +
    ' 次。' +
    (stats.hits > best
      ? '这段样本领先，仍需更多独立记录验证。'
      : 'Q2 未超过这个简单基准。')
  );
}
function compare(m) {
  const tbody = el('comparisons');
  tbody.replaceChildren();
  const cell = (k, n) => (n ? k + '/' + n + ' · ' + rate(k / n) : '—');
  for (const [label, total, trend] of [
    ['Q2', m.hits, m.hits],
    ['始终猜涨', m.up, m.up],
    ['始终猜跌', m.down, m.down],
    ['始终猜震荡', m.neutral, null],
  ]) {
    const tr = document.createElement('tr');
    tr.append(
      item('td', label),
      item('td', cell(total, m.settled)),
      item('td', trend === null ? '不适用' : cell(trend, m.effective)),
    );
    tbody.append(tr);
  }
}
export function filteredRows(rows, filter) {
  if (filter === 'missedUp' || filter === 'missedDown')
    return rows.filter((r) =>
      missedMove(r, filter === 'missedUp' ? '涨' : '跌'),
    );
  return rows.filter((r) =>
    filter === 'calls'
      ? r.direction !== '观望'
      : filter === 'wrong'
        ? r.correct === false
        : filter === 'missing'
          ? r.status === '缺失到期报价'
          : filter === 'pass'
            ? r.direction === '观望'
            : true,
  );
}
function ledger(rows) {
  const box = el('dailyLedger');
  box.replaceChildren();
  if (!rows.length) box.append(item('p', '当前筛选下暂无记录。'));
  for (const r of rows.slice().reverse()) {
    const line = item('div', '', 'day-row');
    const status =
      r.correct === true
        ? '命中'
        : r.correct === false
          ? '未中'
          : r.status === '已结算'
            ? '不计分'
            : r.status;
    const result =
      r.status === '已结算'
        ? short(r.exitAt) +
          ' ' +
          yuan(r.exit) +
          ' · ' +
          r.actual +
          ' ' +
          diff(r.move)
        : md(r.target) + ' 核对';
    const start = item('div', '');
    start.append(
      item('b', short(r.at) + ' ' + yuan(r.entry) + ' · ' + r.direction),
      item('small', r.reason + ' · ' + result),
    );
    line.append(start, item('span', status, 'pill'));
    box.append(line);
  }
  el('downloadRows').disabled = !rows.length;
}
export function asCsv(rows, source) {
  const lines = [
    [
      '来源',
      '模型',
      '观察时间_北京时间',
      '起点元每克',
      '方向',
      '理由',
      '第五次前变动',
      '五次均价',
      '应核对日期',
      '状态',
      '核对时间_北京时间',
      '终点元每克',
      '变动元每克',
      '实际',
      '命中',
      '此前同类次数',
      '同类上涨',
      '同类震荡',
      '同类下跌',
      '估计上涨',
      '估计震荡',
      '估计下跌',
      '实际利率日期',
      '实际利率百分数',
      '变动基点',
      '利率对照方向',
      '有效新闻来源数',
      '新闻净分',
    ],
  ];
  for (const r of rows)
    lines.push([
      source,
      MODEL,
      fmt(r.at),
      r.entry,
      r.direction,
      r.reason,
      r.change,
      r.mean,
      dateKey(r.target),
      r.status,
      r.exitAt ? fmt(r.exitAt) : '',
      r.exit,
      r.move,
      r.actual,
      r.correct === true ? '是' : r.correct === false ? '否' : '',
      r.distribution.similar,
      ...r.distribution.counts,
      ...r.distribution.estimated,
      r.yieldSignal?.date,
      r.yieldSignal?.rate,
      r.yieldSignal?.changeBp,
      r.yieldSignal?.direction,
      r.news?.sources,
      r.news?.score,
    ]);
  return (
    '\uFEFF' +
    lines
      .map((line) =>
        line
          .map((v) => '"' + String(v ?? '').replaceAll('"', '""') + '"')
          .join(','),
      )
      .join('\r\n')
  );
}
function download(rows, trial) {
  const data = asCsv(rows, trial ? '历史试算' : '上线后');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([data], { type: 'text/csv;charset=utf-8' }),
  );
  a.download = trial ? 'gold-q2-replay.csv' : 'gold-q2-forward.csv';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export function recallText(rows, side) {
  const r = missedMoves(rows, side);
  const text = '实际' + side + '满 3.8 元/克';
  if (!r.actual) return '本组暂无' + text + '的核对结果。';
  return (
    text +
    '的 ' +
    r.actual +
    ' 次中，报对 ' +
    r.hit +
    ' 次（' +
    rate(r.recall) +
    '），漏报 ' +
    r.misses +
    ' 次。' +
    (r.misses
      ? '其中 ' +
        r.opposite +
        ' 次报反，' +
        r.abstained +
        ' 次观望' +
        (r.insufficient ? '（含 ' + r.insufficient + ' 次样本不足）' : '') +
        '。'
      : '')
  );
}
function renderStats(view, trial) {
  const rows = trial ? view.trial : view.live,
    m = dailyStats(rows),
    live = dailyStats(view.live);
  el('modeLive').setAttribute('aria-pressed', String(!trial));
  el('modeTrial').setAttribute('aria-pressed', String(trial));
  const first = rows[0],
    last = rows.at(-1),
    period = first
      ? dateKey(first.day) + ' 至 ' + dateKey(last.day) + ' · '
      : '';
  set(
    'forwardSummary',
    (view.start ? short(view.start) + ' 启用' : '等待后台启用') +
      ' · 上线后观察 ' +
      live.observations +
      ' 次，报涨跌 ' +
      live.issued +
      ' 次，已核对 ' +
      live.settled +
      ' 次',
  );
  set(
    'evalPeriod',
    period +
      (trial
        ? '历史试算，只用上线前的起点。试算结果不计入上线成绩。'
        : '上线后逐次保存的判断，历史试算不计入本组。'),
  );
  set('dailyRate', rate(m.accuracy));
  set(
    'dailySample',
    m.settled
      ? m.hits + ' / ' + m.settled + ' 次，含 ' + m.neutral + ' 次震荡'
      : '尚无已核对的预测',
  );
  set('trendRate', rate(m.directional));
  set(
    'trendSample',
    m.effective
      ? m.hits + ' / ' + m.effective + ' 次，剔除震荡'
      : '暂无实际涨跌样本',
  );
  set('dailyCoverage', rate(m.coverage));
  set('dailyIssued', m.issued + ' 次 / ' + m.observations + ' 次观察');
  set('dailyMissing', m.missing + ' 次');
  set('dailyWaiting', '另有 ' + m.waiting + ' 次待核对');
  set('dailyVerdict', verdict(m));
  set('missedUp', recallText(rows, '涨'));
  set('missedDown', recallText(rows, '跌'));
  compare(m);
  set('detailTitle', '逐笔核对 · ' + hint(rows.length ? m.observations : 0));
  const costs = longEvidence(rows, view.history);
  set(
    'longResult',
    costs.settled
      ? '只看偏涨的 ' +
          costs.calls +
          ' 次，能核对 ' +
          costs.settled +
          ' 次，涨满 3.8 元的有 ' +
          costs.hits +
          ' 次。假设按起算价买入、核对价卖出，计入模拟成本后 ' +
          costs.positive +
          ' 次为正，平均每克 ' +
          diff(costs.meanNet) +
          ' 元。'
      : '暂时没有能核对的看涨判断，无法评估买入成本。',
  );
  set(
    'costLimits',
    '上述看涨试算假设单边手续费 0.10%、滑点 0.05%，仅比较起点和终点的价差。实际无法保证按信号价买入。可核对的 ' +
      costs.settled +
      ' 次里，只有 ' +
      costs.timely +
      ' 次在信号后 6 小时内采到后续报价。试算不计入模拟账户。',
  );
  const score = probabilityScores(rows);
  set(
    'scoreSummary',
    score.count
      ? '概率评分共 ' +
          score.count +
          ' 次。Q2 为 ' +
          score.model.toFixed(3) +
          '，不区分方向的历史频率基准为 ' +
          score.baseline.toFixed(3) +
          '。'
      : '暂时没有达到同类样本要求的概率评分。',
  );
  const cut = trial ? (view.start ?? view.asOf) : view.asOf;
  const recent = dailyStats(rows.filter((r) => r.at >= cut - 30 * DAY));
  set(
    'recentPerformance',
    '本组截止日往前 30 个自然日内，' +
      (recent.settled
        ? '全部命中 ' +
          recent.hits +
          '/' +
          recent.settled +
          '。' +
          verdict(recent)
        : '暂无可核对的方向预测。'),
  );
  const selected = () => filteredRows(rows, el('recordFilter').value);
  el('recordFilter').onchange = () => ledger(selected());
  for (const side of ['missedUp', 'missedDown']) {
    const button = el(side + 'Button');
    button.disabled = !filteredRows(rows, side).length;
    button.onclick = () => {
      el('recordFilter').value = side;
      ledger(selected());
      el('records').open = true;
      el('dailyLedger').scrollTop = 0;
      el('detailTitle').focus({ preventScroll: true });
      el('records').scrollIntoView({ block: 'start' });
    };
  }
  el('downloadRows').onclick = () => download(selected(), trial);
  ledger(selected());
}
let selection = null,
  current = null;
function evidenceLabel(kind, rows) {
  const m = compareDriver(rows, kind),
    name = kind === 'yield' ? '利率' : '新闻';
  return (
    name +
    (m.n
      ? '与 Q2 同时给出方向的已核对样本有 ' +
        m.n +
        ' 次。' +
        name +
        '命中 ' +
        m.hits +
        ' 次，同期 Q2 命中 ' +
        m.trendHits +
        ' 次。双方方向相同的 ' +
        m.agreed +
        ' 次中，命中 ' +
        m.agreedHits +
        ' 次。'
      : '暂无可以与 Q2 比较的上线后样本。')
  );
}
function showDrivers(view, d, now) {
  const r = view.all.at(-1);
  const start =
    r?.change != null
      ? view.history.find((p) => p.capturedAt === r.anchorAt)
      : null;
  const end = view.history.find((p) => p.capturedAt === r?.at);
  const parts = attribution(start, end);
  set(
    'driverPeriod',
    parts
      ? short(start.capturedAt) +
          ' 至 ' +
          short(end.capturedAt) +
          ' · 和上方判断使用同一组起止价。'
      : '等待 6 次有效的日间首价。',
  );
  const show = (id, n) => {
    set(id, n == null ? '—' : diff(n));
    el(id).className = n > 0 ? 'up' : n < 0 ? 'down' : '';
  };
  show('changeTotal', parts?.total);
  show('changeGold', parts?.metal);
  show('changeFx', parts?.currency);
  const rates = rateSnapshot(d.realYields, now);
  set('realYield', rates ? rates.rate.toFixed(2) + '%' : '—');
  set(
    'rateChange',
    rates
      ? rates.date.slice(5) +
          ' · ' +
          (rates.changeBp > 0 ? '+' : '') +
          rates.changeBp +
          ' 基点'
      : '缺少近期数据',
  );
  const detail = parts
    ? Math.abs(parts.metal) >= Math.abs(parts.currency)
      ? '本段美元金价的影响更大。'
      : '本段汇率的影响更大。'
    : '';
  set(
    'driverNote',
    detail +
      (rates
        ? (d.yieldUnavailable ? '沿用上次有效数据。' : '') +
          '美国实际利率从 ' +
          rates.from.slice(5) +
          ' 的 ' +
          rates.prior.toFixed(2) +
          '% 变为 ' +
          rates.date.slice(5) +
          ' 的 ' +
          rates.rate.toFixed(2) +
          '%。'
        : '暂不使用缺失或过期的利率数据。') +
      '利率和新闻只做对照，不改变预测。',
  );
  set('rateEvidence', evidenceLabel('yield', view.live));
  set('newsEvidence', evidenceLabel('news', view.live));
}
export function renderDaily(history, quant, now, data = {}) {
  current = { ...splitHistory(history, quant), history };
  const sample = sampling(history, current.asOf);
  const first = history[0]?.capturedAt ?? current.asOf;
  let slots = 0,
    observed = 0;
  const present = new Set(current.all.map((x) => x.day));
  for (
    let d = dayOf(Math.max(first, current.asOf - 30 * DAY));
    windowEnd(d) <= current.asOf;
    d++
  ) {
    if (isWeekday(d)) {
      slots++;
      if (present.has(d)) observed++;
    }
  }
  set(
    'samplingQuality',
    '截至 ' +
      short(current.asOf) +
      '，近 30 天 ' +
      sample.samples +
      ' 笔后台报价' +
      (sample.median != null
        ? '，间隔中位数 ' + sample.median.toFixed(1) + ' 小时'
        : '') +
      '。已结束的 ' +
      slots +
      ' 个工作日窗口中，' +
      observed +
      ' 个有有效首价。',
  );
  const update = (trial) => {
    selection = trial;
    el('recordFilter').value = 'all';
    renderStats(current, trial);
  };
  el('modeLive').onclick = () => update(false);
  el('modeTrial').onclick = () => update(true);
  chart(current.all);
  showDrivers(current, data, now);
  outlook(current, now);
  renderStats(current, selection ?? !current.live.length);
}
export function renderStress(study) {
  if (study.model !== MODEL || study.move !== MOVE)
    throw Error('Study version mismatch');
  const cell = (k, n) => (n ? k + '/' + n + ' · ' + rate(k / n) : '—');
  const table = el('stressTable');
  table.replaceChildren();
  const { full, early, recent, throughAugust: next, lag, lagNext } = study;
  const pct = (r) => rate(r.hits / (r.up + r.down));
  for (const [label, r] of [
    ['2013–25', full],
    ['2013–20', early],
    ['2021–25', recent],
    ['2026 前8月', next],
  ]) {
    const tr = document.createElement('tr');
    tr.append(
      item('td', label),
      item('td', cell(r.hits, r.up + r.down)),
      item('td', cell(r.up, r.up + r.down)),
    );
    table.append(tr);
  }
  set(
    'stressResult',
    '2013 至 2025 年的涨跌方向命中率为 ' +
      pct(full) +
      '，2026 年前 8 个月为 ' +
      pct(next) +
      '。表现随时期变化。',
  );
  set(
    'stressMissing',
    '若把震荡也计入分母，前一段命中 ' +
      cell(full.hits, full.settled) +
      '，后一段命中 ' +
      cell(next.hits, next.settled) +
      '。分别有 ' +
      full.missing +
      ' 次和 ' +
      next.missing +
      ' 次缺少核对价。首行包含下方两段年份，不能重复相加。',
  );
  set(
    'stressFx',
    '若把汇率换成前一个配对日的值，两个时期的涨跌方向命中率分别变为 ' +
      pct(lag) +
      ' 和 ' +
      pct(lagNext) +
      '。起算价变化会改变出手日期和样本数。',
  );
}
export function tickDaily(now) {
  if (current) outlook(current, now);
}
export function bindBankInputs() {
  const buy = el('bankBuy'),
    sell = el('bankSell'),
    fee = el('bankFee');
  function update() {
    if (!buy.value || !sell.value) {
      set('bankResult', '等待银行买卖价。已含在报价里的费用无需重复填写。');
      return;
    }
    const amounts = bankBreakEven(
      buy.valueAsNumber,
      sell.valueAsNumber,
      fee.value ? fee.valueAsNumber : 0,
    );
    if (!amounts || ![buy, sell, fee].every((input) => input.validity.valid)) {
      set(
        'bankResult',
        '请检查金额和方向。你买入的价格通常较高，费用应为非负数，最多保留两位小数。',
      );
      return;
    }
    const n = amounts.remaining;
    const status =
      Math.abs(n) < 1e-8
        ? '正好回本'
        : n > 0
          ? '每克还剩 ' + yuan(n)
          : '每克还差 ' + yuan(-n);
    set(
      'bankResult',
      '当前价差 ' +
        yuan(amounts.spread) +
        '/克。银行回购价需上涨 ' +
        yuan(amounts.rise) +
        ' 至 ' +
        yuan(amounts.exit) +
        '/克才能回本。若上涨 3.8 元，' +
        status +
        '。',
    );
  }
  for (const field of [buy, sell, fee]) field.addEventListener('input', update);
}
