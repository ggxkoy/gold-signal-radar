import { DAY, HOUR } from './quant-engine.mjs';
const valid = (n) => Number.isFinite(n) && n > 0;
export const validFX = (m, now) =>
  valid(m?.usdCny) &&
  valid(m.fxUpdatedAt) &&
  m.fxUpdatedAt <= now &&
  now - m.fxUpdatedAt <= 3 * DAY;
export function newer(first, second) {
  if (!first) return second;
  if (!second) return first;
  const gap = Date.parse(second.updatedAt) - Date.parse(first.updatedAt);
  return gap > 0 || (gap === 0 && second.fxUpdatedAt > first.fxUpdatedAt)
    ? second
    : first;
}
export async function fetchMarket(
  get,
  cached,
  refreshFX = true,
  clock = Date.now,
) {
  const now = clock();
  const needFX =
    refreshFX && (!validFX(cached, now) || now - cached.fxUpdatedAt >= DAY);
  const [gold, response] = await Promise.all([
    get('https://api.gold-api.com/price/XAU'),
    needFX
      ? get('https://open.er-api.com/v6/latest/USD').catch(() => null)
      : null,
  ]);
  const received = clock(),
    at = Date.parse(gold.updatedAt);
  if (!valid(gold.price) || !valid(at) || at > received || received - at > HOUR)
    throw new Error('金价无效或超过一小时');
  const candidate = {
    usdCny: response?.rates?.CNY,
    fxUpdatedAt: Number(response?.time_last_update_unix) * 1000,
  };
  const fx =
    validFX(candidate, received) &&
    (!validFX(cached, received) || candidate.fxUpdatedAt > cached.fxUpdatedAt)
      ? candidate
      : cached;
  if (!validFX(fx, received)) throw new Error('汇率无效或超过三天');
  return {
    usdOz: gold.price,
    usdCny: fx.usdCny,
    cnyGram: (gold.price * fx.usdCny) / 31.1034768,
    updatedAt: gold.updatedAt,
    fxUpdatedAt: fx.fxUpdatedAt,
  };
}
