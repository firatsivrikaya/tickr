import type { Chart } from './chart/Chart';
import { PAGE_SIZE, servedInterval } from './data/chartData';
import { fetchRange } from './data/history';
import { intervalMs, pineInterval } from './data/intervals';
import { resolvePineSymbol } from './data/pineSymbol';
import { isIntraday } from './data/regularHours';
import type { Candle, DataFeed, Interval } from './data/types';
import { MAGNIFIER, mergeIntrabar, parseSeries } from './indicators/intrabars';
import { MAX_INTRABARS, magnifierInterval } from './indicators/magnifier';

// Pages of shorter-timeframe bars a script's request.security_lower_tf() may load, so one script can't spend a data
// source's request budget.
const INTRABAR_PAGES = 20;

export interface SeriesTarget {
  symbol: string;
  interval: Interval;
  regularHours: boolean;
  dividends?: boolean;
}

export interface Series extends SeriesTarget {
  warmup: number;
  max: number;
}

export function resolveSeries(feed: Pick<DataFeed, 'supportsInterval'>, key: string, chart: SeriesTarget): Series | null {
  const supports = (symbol: string, interval: Interval) => feed.supportsInterval?.(symbol, interval) ?? true;
  if (key === MAGNIFIER) {
    const interval = magnifierInterval(chart.interval, (i) => supports(chart.symbol, i));
    // A day's own bar covers the regular session alone, whatever hours the chart shows.
    const regularHours = chart.regularHours || !isIntraday(chart.interval);
    return interval ? { ...chart, interval, regularHours, warmup: 0, max: MAX_INTRABARS } : null;
  }
  const named = parseSeries(key);
  const asked = named.timeframe === '' ? chart.interval : pineInterval(named.timeframe);
  const max = INTRABAR_PAGES * PAGE_SIZE;
  if (named.symbol === null) {
    return asked && intervalMs(asked) < intervalMs(chart.interval) && supports(chart.symbol, asked)
      ? { ...chart, interval: asked, warmup: 0, max }
      : null;
  }
  const symbol = resolvePineSymbol(named.symbol);
  const interval = symbol && asked && servedInterval(feed, symbol, asked);
  return interval ? { ...chart, symbol, interval, warmup: PAGE_SIZE * intervalMs(interval), max } : null;
}

interface Held {
  series: Series;
  from: number;
  bars: Candle[];
}

// The bars a chart's scripts read besides its own, fetched back to its first bar and streamed live.
export class ScriptSeries {
  private key = '';
  private readonly held = new Map<string, Held>();
  private stops: (() => void)[] = [];
  private gone = new AbortController();

  constructor(
    private readonly feed: DataFeed,
    private readonly chart: Chart,
  ) {}

  stop() {
    this.stops.forEach((stop) => stop());
    this.stops = [];
    this.gone.abort();
    this.gone = new AbortController();
    this.held.clear();
    this.key = '';
    this.chart.clearIntrabars();
  }

  watch(target: SeriesTarget) {
    const first = this.chart.firstCandle();
    const wanted = new Map<string, Series>();
    for (const key of first ? this.chart.wantedIntrabars() : []) {
      const series = resolveSeries(this.feed, key, target);
      if (series) {
        wanted.set(key, series);
      }
    }
    const key = wanted.size ? `${target.symbol}|${target.interval}|${[...wanted.keys()].sort().join(',')}` : '';
    if (key !== this.key) {
      this.stop();
      this.key = key;
      for (const [name, series] of wanted) {
        void this.open(name, series, first!.time - series.warmup);
      }
      return;
    }
    for (const [name, held] of this.held) {
      void this.reachBack(name, held, first!.time - held.series.warmup);
    }
  }

  private async open(name: string, series: Series, from: number) {
    const { signal } = this.gone;
    const { symbol, interval, regularHours, dividends } = series;
    let shown = false;
    const early: Candle[] = [];
    this.stops.push(
      this.feed.subscribeCandles(
        symbol,
        interval,
        (c) => (shown ? this.chart.updateIntrabar(name, c) : mergeIntrabar(early, c)),
        undefined,
        undefined,
        { regularHours, dividends },
      ),
    );
    const bars = await this.recent(series, from, signal);
    if (signal.aborted) {
      return;
    }
    for (const c of early) {
      mergeIntrabar(bars, c);
    }
    shown = true;
    this.held.set(name, { series, from, bars });
    this.chart.setIntrabars(name, bars);
    const first = this.chart.firstCandle();
    if (first) {
      void this.reachBack(name, this.held.get(name)!, first.time - series.warmup);
    }
  }

  private async recent({ symbol, interval, regularHours, dividends, max }: Series, from: number, signal: AbortSignal) {
    const now = Date.now();
    const span = Math.ceil((now - from) / intervalMs(interval)) + 1;
    const limit = Math.min(INTRABAR_PAGES * PAGE_SIZE, max, Math.max(PAGE_SIZE, span));
    const bars = await this.feed.fetchCandles(symbol, interval, { regularHours, dividends, limit, signal }).catch(() => []);
    const kept = bars.filter((c) => c.time >= from);
    const whole = !kept.length || kept.length < bars.length || kept[0].time <= from;
    if (whole || signal.aborted) {
      return kept;
    }
    const request = { from, to: kept[0].time - 1, regularHours, dividends, signal, max: max - kept.length };
    const older = await fetchRange(this.feed, symbol, interval, request).catch((): Candle[] => []);
    return older.concat(kept);
  }

  private async reachBack(name: string, held: Held, from: number) {
    const { series, bars } = held;
    const first = bars[0];
    const max = series.max - bars.length;
    if (from >= held.from || max <= 0 || !first) {
      return;
    }
    held.from = from;
    const { signal } = this.gone;
    const { symbol, interval, regularHours, dividends } = series;
    const request = { from, to: first.time - 1, regularHours, dividends, signal, max };
    const older = await fetchRange(this.feed, symbol, interval, request).catch((): Candle[] => []);
    if (!signal.aborted && older.length) {
      held.bars = older.filter((c) => c.time < held.bars[0].time).concat(held.bars);
      this.chart.setIntrabars(name, held.bars);
    }
  }
}
