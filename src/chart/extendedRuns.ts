import type { Candle, TradingSession } from '../data/types';

// Calls `paint` for each stretch of bars lying wholly in the pre-market or wholly after hours. A stretch of one bar
// is skipped: where a bar is as long as the session it sits in (4h after hours), a tint colours bars, not sessions.
export function eachExtendedRun(
  candles: readonly Candle[],
  from: number,
  to: number,
  ms: number,
  sessions: readonly TradingSession[],
  paint: (first: number, last: number, post: boolean) => void,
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
  let runPost = false;
  for (let i = from; i <= to + 1; i++) {
    let extended = false;
    let post = false;
    if (i <= to) {
      const t = candles[i].time;
      while (k < sessions.length && sessions[k].close <= t) {
        k++;
      }
      extended = k >= sessions.length || t + ms <= sessions[k].open;
      post = extended && k > 0 && (k >= sessions.length || t < sessions[k].preOpen);
    }
    if (runStart >= 0 && (!extended || post !== runPost)) {
      if (i - runStart > 1) {
        paint(runStart, i - 1, runPost);
      }
      runStart = -1;
    }
    if (extended && runStart < 0) {
      runStart = i;
      runPost = post;
    }
  }
}
