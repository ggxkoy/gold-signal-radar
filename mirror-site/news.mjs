// Separate, versioned comparison. Q1 continues to use the original rules.
import { DAY } from './quant-engine.mjs';
export const NEWS_RULE = 'explicit-headlines-v1';
const rules = [
  [
    '降息预期增强',
    1,
    /降息预期(?:升温|增加|增强)|提前降息|美联储(?:转鸽|偏鸽|释放鸽派)|\bdovish (?:fed|fomc)\b|\b(?:fed|fomc)(?: turns| stays| remains| sounds| signals a)? (?:more )?dovish\b|\bfed (?:rate[ -]?)?cut (?:bets|odds|expectations) (?:rise|increase|grow)\b/i,
  ],
  [
    '降息预期减弱',
    -1,
    /降息预期(?:降温|减少|减弱)|推迟降息|美联储(?:转鹰|偏鹰|释放鹰派)|\bhawkish (?:fed|fomc)\b|\b(?:fed|fomc)(?: turns| stays| remains| sounds| signals a)? (?:more )?hawkish\b|\bfed (?:rate[ -]?)?cut (?:bets|odds|expectations) (?:fall|fade|drop)\b/i,
  ],
  [
    '美元走弱',
    1,
    /美元(?:指数)?(?:下跌|走弱|回落|下滑)|\b(?:dollar(?: index)?|dxy) (?:falls(?! short)|weakens|slides|declines|retreats|drops)\b/i,
  ],
  [
    '美元走强',
    -1,
    /美元(?:指数)?(?:上涨|走强|攀升|上扬)|\b(?:dollar(?: index)?|dxy) (?:rises|strengthens|gains|climbs|advances|rebounds)\b/i,
  ],
  [
    '美国收益率下降',
    1,
    /(?:实际利率|美债收益率)(?:下降|走低|下行|回落)|\b(?:us(?: \d+[- ]year)?|treasury|tips|real) yields? (?:falls?|drops?|retreats?|declines?|slips?)\b/i,
  ],
  [
    '美国收益率上升',
    -1,
    /(?:实际利率|美债收益率)(?:上升|走高|上涨|上行)|\b(?:us(?: \d+[- ]year)?|treasury|tips|real) yields? (?:rises?|climbs?|jumps?|surges?)\b/i,
  ],
  [
    '央行购金',
    1,
    /央行(?:购金|(?:增持|购买|买入).{0,10}黄金)|central banks? (?:buy|add|boost)s?\b.{0,24}\bgold\b/i,
  ],
  [
    '央行售金',
    -1,
    /央行(?:售金|(?:减持|出售|卖出).{0,10}黄金)|central banks? (?:sell|reduce)s?\b.{0,24}\bgold\b/i,
  ],
  [
    '避险升级',
    1,
    /冲突升级|战争爆发|\bconflict escalates\b|\bwar breaks out\b/i,
  ],
  [
    '风险缓和',
    -1,
    /停火协议达成|达成和平协议|\bceasefire (?:agreed|signed)\b|\bpeace deal (?:signed|reached)\b/i,
  ],
  [
    '黄金ETF流入',
    1,
    /黄金\s?ETF(?:流入|增持)|\bgold (?:etfs?|funds?)\b.{0,16}\binflows?\b/i,
  ],
  [
    '黄金ETF流出',
    -1,
    /黄金\s?ETF(?:流出|减持)|\bgold (?:etfs?|funds?)\b.{0,16}\boutflows?\b/i,
  ],
];
const ambiguous =
  /(?:并未|没有|否认|不会|未能|未见|并非|不再|是否|若|如果|假如|传闻|可能|或将|预计|尚未|并不|未达|未曾|[?？]|\b(?:no|not|never|neither|denies|denied|unlikely|could|might|may|if|unless|would|expected|expects|rumou?rs?|fears|risks?|fails?|failed|doubts?|avoids?)\b|n['’]t\b)/i;
function clean(s) {
  return s
    .replace(
      /\b(?:australian|canadian|new zealand|kiwi|aussie|hong kong|singapore|taiwan|nz|hk|singaporean|mexican|jamaican|bermudian|new taiwan|canada|fiji) dollar\b/gi,
      'other currency',
    )
    .replace(/\b(?:usd|u\.s\. dollar)\b/gi, 'us dollar')
    .replace(
      /(?:英国|日本|欧元区|欧洲|加拿大|澳大利亚)(?:央行)?(?:的)?(?:降息预期|实际利率)/g,
      '其他利率',
    )
    .replace(/美元兑(?:日元|加元|欧元|人民币|英镑)/g, '货币对');
}
export function analyseNews(raw) {
  const clauses = String(raw ?? '')
    .trim()
    .split(/[。；;！!\n]+/u)
    .filter((x) => x && !ambiguous.test(x))
    .map(clean);
  const hits = rules
    .filter(([, , pattern]) => clauses.some((c) => pattern.test(c)))
    .map(([label, sign]) => ({ label, sign }));
  const score = hits.reduce((s, h) => s + h.sign, 0);
  const agreement = hits.length ? Math.abs(score) / hits.length : 0;
  return {
    hits,
    score,
    agreement,
    direction: agreement !== 1 ? '观望' : score > 0 ? '涨' : '跌',
  };
}
export function newsSnapshot(items, now) {
  const seen = new Set(),
    selected = [];
  for (const item of items ?? []) {
    const t = Date.parse(item.publishedAt);
    const id = String(item.title)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
    if (
      !item.source ||
      !id ||
      !Number.isFinite(t) ||
      t > now ||
      now - t > DAY ||
      seen.has(id)
    )
      continue;
    seen.add(id);
    const result = analyseNews(item.title);
    if (result.direction !== '观望') selected.push({ ...item, ...result });
  }
  return {
    rule: NEWS_RULE,
    items: selected,
    score: selected.reduce((a, r) => a + Math.sign(r.score), 0),
    sources: new Set(selected.map((r) => r.source)).size,
  };
}
