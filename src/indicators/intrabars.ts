import type { Candle } from '../data/types.ts';

export function mergeIntrabar(list: Candle[], c: Candle) {
  const last = list[list.length - 1];
  if (last && last.time === c.time) {
    list[list.length - 1] = c;
  } else if (!last || c.time > last.time) {
    list.push(c);
  }
}

export const MAGNIFIER = 'magnifier';

export const symbolSeries = (symbol: string, timeframe: string) => `${symbol}|${timeframe}`;

export function parseSeries(key: string): { symbol: string | null; timeframe: string } {
  const at = key.lastIndexOf('|');
  return at < 0 ? { symbol: null, timeframe: key } : { symbol: key.slice(0, at), timeframe: key.slice(at + 1) };
}
