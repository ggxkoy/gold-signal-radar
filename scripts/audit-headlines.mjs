// Read-only study of the news actually captured at each daily price point.
// Requires full Git history. Only return counts, not a copy of the news archive.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { newsSnapshot as oldSnapshot } from '../mirror-site/quant-engine.mjs';
import { newsSnapshot, NEWS_RULE } from '../mirror-site/news.mjs';
import { compareDriver } from '../mirror-site/drivers.mjs';
import { splitHistory } from '../mirror-site/daily-view.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const read = async (name) =>
  JSON.parse(
    await readFile(
      new URL('../mirror-site/' + name + '.json', import.meta.url),
      'utf8',
    ),
  );
const [h, q] = await Promise.all(['history', 'quant-state'].map(read));
const rows = splitHistory(h, q).trial;
const wanted = new Map(rows.map((r) => [r.at, r]));
const options = { cwd, encoding: 'utf8' };
if (
  execFileSync(
    'git',
    ['rev-parse', '--is-shallow-repository'],
    options,
  ).trim() !== 'false'
)
  throw Error('Full Git history required');
const hashes = execFileSync(
  'git',
  ['log', '--format=%H', '--reverse', '--', 'mirror-site/data.json'],
  options,
)
  .trim()
  .split('\n');
const versions = new Map();
for (let i = 0; i < hashes.length && versions.size < wanted.size; i += 32) {
  const refs = hashes
    .slice(i, i + 32)
    .map((hash) => hash + ':mirror-site/data.json');
  const buf = execFileSync('git', ['cat-file', '--batch'], {
    cwd,
    input: refs.join('\n') + '\n',
    maxBuffer: 64 * 1024 * 1024,
  });
  let start = 0;
  for (const ref of refs) {
    const newline = buf.indexOf(10, start),
      header = buf.subarray(start, newline).toString().split(' '),
      size = Number(header[2]);
    if (header[1] !== 'blob' || !Number.isFinite(size))
      throw Error('Missing history ' + ref);
    const d = JSON.parse(buf.subarray(newline + 1, newline + 1 + size));
    start = newline + 2 + size;
    const at = Date.parse(d.updatedAt),
      row = wanted.get(at);
    if (
      row &&
      !versions.has(at) &&
      row.entry === d.market?.cnyGram &&
      Date.parse(d.market.updatedAt) === row.quoteAt
    )
      versions.set(at, d.items ?? []);
  }
}
function audit(snapshot) {
  const eligible = rows
    .filter((r) => versions.has(r.at))
    .map((r) => {
      const news = snapshot(versions.get(r.at), r.at);
      return {
        ...r,
        news: {
          score: news.score,
          count: news.items.length,
          sources: news.sources,
        },
      };
    });
  return {
    observations: eligible.length,
    withoutMatches: eligible.filter((r) => !r.news.count).length,
    twoSources: eligible.filter((r) => r.news.sources >= 2).length,
    matchedDates: compareDriver(eligible, 'news'),
  };
}
console.log(
  JSON.stringify(
    {
      asOf: new Date(q.updatedAt).toISOString(),
      trialOnly: true,
      trialRows: rows.length,
      matchedVersions: versions.size,
      oldRules: audit(oldSnapshot),
      [NEWS_RULE]: audit(newsSnapshot),
    },
    null,
    2,
  ),
);
if (versions.size !== rows.length) process.exitCode = 1;
