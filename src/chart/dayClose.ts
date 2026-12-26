import type { Candle, TradingSession } from '../data/types';

// The last regular-hours close before the newest bar's trading day.
export function previousDayClose(
  candles: readonly Candle[],
  dayOf: (time: number) => number,
  sessions: readonly TradingSession[] | null,
): number | null {
  let i = candles.length - 1;
  if (i < 0) {
    return null;
  }
  const today = dayOf(candles[i].time);
  while (i >= 0 && dayOf(candles[i].time) === today) {
    i--;
  }
  if (!sessions?.length) {
    return candles[i]?.close ?? null;
  }
  let k = sessions.length - 1;
  for (; i >= 0; i--) {
    const t = candles[i].time;
    while (k >= 0 && sessions[k].open > t) {
      k--;
    }
    if (k < 0 || t < sessions[k].close) {
      return candles[i].close;
    }
  }
  return null;
}
