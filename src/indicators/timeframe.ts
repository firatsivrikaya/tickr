import { addBuyVolume, type Candle } from '../data/types';
import { intervalLabel, intervalMs, periodStart, UTC_CALENDAR, type Interval } from '../data/intervals.ts';
import type { IndicatorDef, Study, StudyBar } from './registry.ts';

export const TIMEFRAMES: Interval[] = ['5m', '15m', '30m', '1h', '2h', '4h', '12h', '1d', '1w', '1M'];

// Built-in indicators only: community and user scripts can ask for other timeframes themselves (request.security),
// and futures data and volume profiles are tied to the chart's own bars.
export const supportsTimeframe = (def: IndicatorDef) =>
  !def.author && !def.id.startsWith('script:') && !def.profile && !def.derivative;

// Longer timeframes than the chart's, to offer for an indicator on it.
export const timeframesFor = (chartIntervalMs: number) => TIMEFRAMES.filter((tf) => intervalMs(tf) > chartIntervalMs);

// Computes `def` on bars of a longer timeframe, built from the chart's own bars as they arrive, and shows on each
// chart bar the value of the last longer bar that has closed. Waiting for the close means history never changes
// once drawn: a forming 4h bar would otherwise repaint every 15m bar inside it.
export function onTimeframe(def: IndicatorDef, interval: Interval): IndicatorDef {
  return {
    ...def,
    label: (p) => `${def.label(p)} · ${intervalLabel(interval)}`,
    alerts: undefined,
    create: (params, ctx, texts) => {
      const inner = def.create(params, { ...ctx, intervalMs: intervalMs(interval), lastBar: undefined }, texts);
      if (intervalMs(interval) <= ctx.intervalMs) {
        return inner;
      }
      return new HigherTimeframe(inner, interval, ctx.calendar ?? UTC_CALENDAR, ctx.history?.(interval) ?? null);
    },
  };
}

const EMPTY: StudyBar = { values: [] };

class HigherTimeframe implements Study {
  private bucket: Candle | null = null;
  private closed: StudyBar = EMPTY;
  private warm: readonly Candle[] | null;

  constructor(
    private readonly inner: Study,
    private readonly interval: Interval,
    private readonly calendar: typeof UTC_CALENDAR,
    warm: readonly Candle[] | null,
  ) {
    this.warm = warm;
  }

  step(c: Candle, commit: boolean): StudyBar {
    const start = periodStart(c.time, this.interval, this.calendar);
    // Fetched bars of the longer interval from before the chart's first bar warm the study up, so the chart's first
    // bars already show it; those overlapping the chart are left to be built from the chart's own bars.
    if (this.warm) {
      for (const h of this.warm) {
        if (h.time < start) {
          this.closed = copy(this.inner.step(h, true));
        }
      }
      this.warm = null;
    }
    const bucket = this.bucket;
    if (!bucket || bucket.time !== start) {
      // `c` opens a new period, so the bucket so far is a whole closed bar.
      const shown = bucket ? copy(this.inner.step(bucket, commit)) : this.closed;
      if (commit) {
        this.closed = shown;
        this.bucket = { ...c, time: start };
      }
      return shown;
    }
    if (commit) {
      bucket.high = Math.max(bucket.high, c.high);
      bucket.low = Math.min(bucket.low, c.low);
      bucket.close = c.close;
      bucket.volume += c.volume;
      bucket.buyVolume = addBuyVolume(bucket.buyVolume, c.buyVolume);
    }
    return this.closed;
  }
}

// Studies may reuse the arrays they return, and a closed bar's values are shown for many chart bars after it.
const copy = (bar: StudyBar): StudyBar => ({ values: [...bar.values], ...(bar.colors ? { colors: [...bar.colors] } : {}) });
