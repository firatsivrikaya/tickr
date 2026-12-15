import type { Candle } from '../data/types.ts';

// Bars cross to and from a worker as flat arrays of six numbers each.
export const unpack = (a: ArrayLike<number>, i = 0): Candle => ({
  time: a[i],
  open: a[i + 1],
  high: a[i + 2],
  low: a[i + 3],
  close: a[i + 4],
  volume: a[i + 5],
});

export const unpackAll = (a: ArrayLike<number>) => Array.from({ length: a.length / 6 }, (_, k) => unpack(a, k * 6));

export const pack = (c: Candle) => [c.time, c.open, c.high, c.low, c.close, c.volume];

export function packAll(bars: readonly Candle[]) {
  const out = new Float64Array(bars.length * 6);
  bars.forEach((c, i) => {
    const at = i * 6;
    out[at] = c.time;
    out[at + 1] = c.open;
    out[at + 2] = c.high;
    out[at + 3] = c.low;
    out[at + 4] = c.close;
    out[at + 5] = c.volume;
  });
  return out;
}
