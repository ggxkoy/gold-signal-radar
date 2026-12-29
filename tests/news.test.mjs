import test from 'node:test';
import assert from 'node:assert/strict';
import { analyseNews, newsSnapshot, NEWS_RULE } from '../mirror-site/news.mjs';
import { DAY, analyseNews as original } from '../mirror-site/quant-engine.mjs';

test('non-US dollars and non-Fed policy are not treated as US signals', () => {
  for (const t of [
    'Canadian Dollar strengthens',
    'Australian Dollar gains against Japanese Yen',
    'New Zealand Dollar weakens on data',
    'Hawkish RBA minutes',
    'ECB turns dovish',
    'UK yields rise',
    '央行增持美国国债',
    '日本央行降息预期升温',
    '日元兑美元汇率上涨',
    'Dollar falls short of a breakout',
  ])
    assert.equal(analyseNews(t).direction, '观望', t);
  assert.equal(
    analyseNews('Australian Dollar weakens as US Dollar gains').direction,
    '跌',
  );
  assert.equal(original('Australian Dollar gains').direction, '跌');
});
test('questions, negation, hypotheticals, opposing effects and indirect mentions abstain', () => {
  for (const s of [
    'Did the Dollar fall?',
    'Dollar falls?',
    'Would a hawkish Fed hurt gold?',
    'Fed is not hawkish',
    'No ceasefire signed',
    '美元指数并未下跌',
    '美元指数回落了吗？',
    '若美债收益率下降，美元走弱',
    '美元走强，央行增持黄金',
    'Gold fell 2%',
    '美元走弱，美债收益率上升',
    'A peace deal has failed',
    '央行未增持黄金',
  ])
    assert.equal(analyseNews(s).direction, '观望', s);
});
test('explicit independent factors count once per title with the original Chinese examples', () => {
  for (const [t, d] of [
    ['降息预期升温，美元指数回落。', '涨'],
    ['美联储转鹰', '跌'],
    ['Dollar falls', '涨'],
    ['US Dollar strengthens', '跌'],
    ['Fed turns dovish', '涨'],
    ['US Treasury yields rise', '跌'],
    ['US 10-year yields fall', '涨'],
    ['实际利率走低', '涨'],
    ['央行减持黄金', '跌'],
    ['Gold ETF outflows accelerate', '跌'],
    ['停火协议达成', '跌'],
    ['冲突升级', '涨'],
  ])
    assert.equal(analyseNews(t).direction, d, t);
  const now = Date.UTC(2026, 11, 28);
  const n = (title, t = now, source = 'A') => ({
    title,
    source,
    publishedAt: new Date(t).toISOString(),
  });
  const s = newsSnapshot(
    [
      n('美元走弱，降息预期升温'),
      n('美元走弱 降息预期升温', now, 'B'),
      n('美元走强', now - DAY - 1),
      n('美元走强', now + 1),
      n('Dollar rises', now, 'C'),
    ],
    now,
  );
  assert.equal(s.rule, NEWS_RULE);
  assert.equal(s.items.length, 2);
  assert.equal(s.sources, 2);
  assert.equal(s.score, 0);
});
