import type { Candle } from '../data/types';

export interface VolumeProfile {
  low: number;
  step: number;
  up: number[];
  down: number[];
  poc: number;
  valueLow: number;
  valueHigh: number;
}

// Each bar's volume is spread evenly over its high–low range, so it lands in every row the bar
// trades through in proportion to the overlap.
export function volumeProfile(candles: Candle[], from: number, to: number, rows: number, valueArea: number): VolumeProfile | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i <= to; i++) {
    lo = Math.min(lo, candles[i].low);
    hi = Math.max(hi, candles[i].high);
  }
  if (!(hi > lo) || rows < 1) {
    return null;
  }
  const step = (hi - lo) / rows;
  const up = new Array<number>(rows).fill(0);
  const down = new Array<number>(rows).fill(0);

  for (let i = from; i <= to; i++) {
    const c = candles[i];
    const target = c.close >= c.open ? up : down;
    const span = c.high - c.low;
    const first = Math.min(rows - 1, Math.floor((c.low - lo) / step));
    const last = Math.min(rows - 1, Math.floor((c.high - lo) / step));
    if (span === 0) {
      target[first] += c.volume;
      continue;
    }
    for (let r = first; r <= last; r++) {
      const overlap = Math.min(c.high, lo + (r + 1) * step) - Math.max(c.low, lo + r * step);
      if (overlap > 0) {
        target[r] += (c.volume * overlap) / span;
      }
    }
  }

  const total = up.map((u, r) => u + down[r]);
  let poc = 0;
  for (let r = 1; r < rows; r++) {
    if (total[r] > total[poc]) {
      poc = r;
    }
  }
  const sum = total.reduce((a, b) => a + b, 0);
  let [a, b] = [poc, poc];
  let covered = total[poc];
  while (covered < (sum * valueArea) / 100 && (a > 0 || b < rows - 1)) {
    const below = a > 0 ? total[a - 1] : -1;
    const above = b < rows - 1 ? total[b + 1] : -1;
    if (above >= below) {
      covered += total[++b];
    } else {
      covered += total[--a];
    }
  }
  return { low: lo, step, up, down, poc, valueLow: a, valueHigh: b };
}
