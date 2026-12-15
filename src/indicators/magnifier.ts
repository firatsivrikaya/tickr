import { intervalMs, type Interval } from '../data/intervals.ts';

// TradingView's documented pairs of chart and intrabar timeframes; a chart between two rows takes the shorter one's.
const PAIRS: [Interval, Interval][] = [
  ['1s', '1s'],
  ['30s', '5s'],
  ['1m', '10s'],
  ['5m', '30s'],
  ['10m', '1m'],
  ['15m', '2m'],
  ['30m', '5m'],
  ['1h', '10m'],
  ['4h', '30m'],
  ['1d', '1h'],
  ['3d', '4h'],
  ['1w', '1d'],
];

export const MAX_INTRABARS = 200_000;

// A source without the documented size gives the next one up that is still shorter than the chart's bars.
export function magnifierInterval(chart: Interval, supports: (interval: Interval) => boolean): Interval | null {
  const ms = intervalMs(chart);
  const at = PAIRS.filter(([bar]) => intervalMs(bar) <= ms).length - 1;
  return PAIRS.slice(Math.max(0, at)).map(([, intrabar]) => intrabar).find((i) => intervalMs(i) < ms && supports(i)) ?? null;
}
