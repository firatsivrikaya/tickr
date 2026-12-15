import { intervalMs, intervalUnit, type Interval } from './intervals.ts';
import type { Candle, TradingSession } from './types.ts';

export const isIntraday = (interval: Interval) => 'Tsmh'.includes(intervalUnit(interval));

// Regular-hours bars start at each session's open (09:30 in New York) and stop at its close, so the native bars they
// are built from must divide the interval and both offsets into the day: 30m for 1h, 15m for 45m, 1m for 7m.
export function regularBase(interval: Interval, natives: readonly Interval[], openOffset: number, closeOffset = 0): Interval | null {
  const ms = intervalMs(interval);
  const divides = (n: Interval) => ms % intervalMs(n) === 0 && openOffset % intervalMs(n) === 0 && closeOffset % intervalMs(n) === 0;
  const fits = natives.filter((n) => isIntraday(n) && divides(n));
  return fits.sort((a, b) => intervalMs(b) - intervalMs(a))[0] ?? null;
}

export function sessionBucket(t: number, ms: number, sessions: TradingSession[]) {
  let lo = 0;
  let hi = sessions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sessions[mid].close <= t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const s = sessions[lo];
  if (!s || t < s.open) {
    return NaN;
  }
  return s.open + Math.floor((t - s.open) / ms) * ms;
}

export const resampleRegular = (base: Candle[], ms: number, sessions: TradingSession[]) =>
  groupBars(base, (t) => sessionBucket(t, ms, sessions));

export function groupBars(base: Candle[], bucketOf: (t: number) => number): Candle[] {
  const out: Candle[] = [];
  let bar: Candle | null = null;
  for (const c of base) {
    const start = bucketOf(c.time);
    if (Number.isNaN(start)) {
      continue;
    }
    if (bar && bar.time === start) {
      bar.high = Math.max(bar.high, c.high);
      bar.low = Math.min(bar.low, c.low);
      bar.close = c.close;
      bar.volume += c.volume;
    } else {
      bar = { time: start, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
      out.push(bar);
    }
  }
  return out;
}
