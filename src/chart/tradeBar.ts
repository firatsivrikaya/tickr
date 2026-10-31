const DAY_MS = 86_400_000;
const dayOf = (time: number) => Math.floor(time / DAY_MS);

// Trades are dated by day, so one at noon in Asia falls before that day's US open: `i` is then the day before's close.
export function tradeBar(candles: readonly { time: number }[], i: number, time: number) {
  const [bar, next] = [candles[i], candles[i + 1]];
  return next && dayOf(next.time) === dayOf(time) && (!bar || dayOf(bar.time) !== dayOf(time)) ? i + 1 : i;
}
