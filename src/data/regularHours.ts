import { intervalMs, intervalUnit, type Interval } from './intervals.ts';
import type { Candle, TradingSession } from './types.ts';

export const isIntraday = (interval: Interval) => 'smh'.includes(intervalUnit(interval));

// Regular-hours bars start at each session's open (09:30 in New York), so the native bars they are built from
// must divide both the interval and the open's offset into the day: 30m for 1h, 15m for 45m, 1m for 7m.
export function regularBase(interval: Interval, natives: readonly Interval[], openOffset: number): Interval | null {
  const ms = intervalMs(interval);
  const fits = natives.filter((n) => isIntraday(n) && ms % intervalMs(n) === 0 && openOffset % intervalMs(n) === 0);
  return fits.sort((a, b) => intervalMs(b) - intervalMs(a))[0] ?? null;
}

// Start of the regular-hours bar holding `t`, counted from that session's open, or NaN outside regular hours.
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

// Groups base bars into regular-hours bars and drops the rest. The last bar of a session ends at the close, so it
// can be shorter than the interval (15:30–16:00 on a 1h chart), as on other charting platforms.
export const resampleRegular = (base: Candle[], ms: number, sessions: TradingSession[]) =>
  groupBars(base, (t) => sessionBucket(t, ms, sessions));

// Merges base bars into the bars `bucketOf` puts them in, dropping those it gives NaN.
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
