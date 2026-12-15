import type { Candle } from '../data/types.ts';

export function mergeIntrabar(list: Candle[], c: Candle) {
  const last = list[list.length - 1];
  if (last && last.time === c.time) {
    list[list.length - 1] = c;
  } else if (!last || c.time > last.time) {
    list.push(c);
  }
}

// The bars a strategy fills its orders along. The script can't name their timeframe, since it depends on what the source has.
export const MAGNIFIER = 'magnifier';

// The series a script reads besides the chart's own bars are keyed by name: a shorter timeframe of the chart's symbol
// ("5"), or another symbol as the script names it, at the chart's timeframe or another ("AMEX:SPY|", "BTCUSDT|D").
export const symbolSeries = (symbol: string, timeframe: string) => `${symbol}|${timeframe}`;

export function parseSeries(key: string): { symbol: string | null; timeframe: string } {
  const at = key.lastIndexOf('|');
  return at < 0 ? { symbol: null, timeframe: key } : { symbol: key.slice(0, at), timeframe: key.slice(at + 1) };
}
