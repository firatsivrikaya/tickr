import type { Candle, TradingSession } from '../data/types';

export type ExtendedPart = 'pre' | 'post' | 'night';

// Calls `paint` for each stretch of bars lying wholly outside the regular session, in one part of it. A stretch of
// one bar is skipped: where a bar is as long as the part it sits in (4h after hours), a tint colours bars, not parts.
export function eachExtendedRun(
  candles: readonly Candle[],
  from: number,
  to: number,
  ms: number,
  sessions: readonly TradingSession[],
  paint: (first: number, last: number, part: ExtendedPart) => void,
) {
  let lo = 0;
  let hi = sessions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sessions[mid].close <= candles[from].time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let k = lo;
  let runStart = -1;
  let runPart: ExtendedPart | null = null;
  for (let i = from; i <= to + 1; i++) {
    let part: ExtendedPart | null = null;
    if (i <= to) {
      const t = candles[i].time;
      while (k < sessions.length && sessions[k].close <= t) {
        k++;
      }
      const s = sessions[k];
      if (!s) {
        part = 'post';
      } else if (t + ms <= s.open) {
        part = t >= s.preOpen ? 'pre' : t >= s.nightOpen ? 'night' : 'post';
      }
    }
    if (runStart >= 0 && part !== runPart) {
      if (i - runStart > 1) {
        paint(runStart, i - 1, runPart!);
      }
      runStart = -1;
    }
    if (part && runStart < 0) {
      runStart = i;
      runPart = part;
    }
  }
}
