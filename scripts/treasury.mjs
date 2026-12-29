import { DAY, HOUR } from '../mirror-site/quant-engine.mjs';
import {
  parseRealRates,
  combineRates,
  yieldURL,
  rateSnapshot,
} from '../mirror-site/drivers.mjs';

export async function treasury(get, previous, clock = Date.now) {
  const now = clock();
  // Daily rates. Poll again after the next US close, or after six hours.
  const last = rateSnapshot(previous, now);
  if (
    last &&
    now - last.observed < 6 * HOUR &&
    Date.parse(last.date) + 2 * DAY > now
  )
    return previous;
  const year = new Date(now).getUTCFullYear();
  const years = [year];
  if (now < Date.UTC(year, 0, 18)) years.push(year - 1);
  const responses = await Promise.allSettled(
    years.map((y) => get(yieldURL(y))),
  );
  const fetchedAt = clock();
  const rows = responses.flatMap((r) =>
    r.status === 'fulfilled' ? parseRealRates(r.value, fetchedAt) : [],
  );
  const result = combineRates(rows, fetchedAt);
  if (!result || !rateSnapshot(result, fetchedAt))
    throw Error('No recent real yields');
  const latest = result.series.at(-1),
    old = previous?.series?.at(-1);
  if (
    old &&
    (old.date > latest.date || (old.date === latest.date && old.at > latest.at))
  )
    throw Error('Regressed rate feed');
  return result;
}
