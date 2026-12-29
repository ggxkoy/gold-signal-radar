// Offline diagnostic only. Q2 forecasts and the paper account are never edited.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { splitHistory } from '../mirror-site/daily-view.mjs';

export function rollingTest(rows) {
  const checked = rows.filter((r) => r.status === '已结算');
  const cases = [];
  const move = (r) => Number(r.actual === '涨' || r.actual === '跌');
  const estimate = (a) =>
    (1 + a.reduce((n, r) => n + move(r), 0)) / (a.length + 2);
  for (const row of checked) {
    const past = checked
      .filter(
        (r) => r.at < row.at && r.exitAt <= row.at && r.exitQuoteAt <= row.at,
      )
      .sort((a, b) => a.exitAt - b.exitAt);
    if (past.length < 20) continue;
    cases.push({
      at: row.at,
      actual: move(row),
      recent: estimate(past.slice(-20)),
      full: estimate(past),
    });
  }
  return cases;
}
export function scores(rows) {
  const test = rollingTest(rows);
  const result = (field) => ({
    hits: test.filter((r) => Number(r[field] >= 0.5) === r.actual).length,
    brier: test.length
      ? test.reduce((sum, r) => sum + (r[field] - r.actual) ** 2, 0) /
        test.length
      : null,
  });
  return {
    evaluated: test.length,
    moved: test.filter((r) => r.actual).length,
    recent: result('recent'),
    full: result('full'),
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const file = async (name) =>
    JSON.parse(
      await readFile(
        new URL('../mirror-site/' + name + '.json', import.meta.url),
        'utf8',
      ),
    );
  const [h, q] = await Promise.all(['history', 'quant-state'].map(file));
  const { trial } = splitHistory(h, q);
  console.log(JSON.stringify({ trialOnly: true, ...scores(trial) }, null, 2));
}
