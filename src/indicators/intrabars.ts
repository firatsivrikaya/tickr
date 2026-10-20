import type { Candle } from '../data/types';

// A live bar of a shorter timeframe: the forming one again, or the next.
export function mergeIntrabar(list: Candle[], c: Candle) {
  const last = list[list.length - 1];
  if (last && last.time === c.time) {
    list[list.length - 1] = c;
  } else if (!last || c.time > last.time) {
    list.push(c);
  }
}
