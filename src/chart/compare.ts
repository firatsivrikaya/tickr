import type { Candle } from '../data/types';

export function alignCloses(times: number[], other: Candle[]): number[] {
  const out = new Array<number>(times.length);
  let j = -1;
  for (let i = 0; i < times.length; i++) {
    while (j + 1 < other.length && other[j + 1].time <= times[i]) {
      j++;
    }
    out[i] = j >= 0 ? other[j].close : NaN;
  }
  return out;
}

export function mergeCandle(candles: Candle[], c: Candle) {
  const last = candles[candles.length - 1];
  if (!last || c.time > last.time) {
    candles.push(c);
  } else if (c.time === last.time) {
    candles[candles.length - 1] = c;
  }
}
