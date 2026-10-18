import { baseInterval, intervalLabel, intervalMs, periodStart, type Calendar, type Interval } from './intervals';
import type { ScreenerListener } from './screener';
import type { Market, SymbolInfo } from './symbols';
import { FeedError, type Candle, type ConnectionState, type DataFeed, type Ticker } from './types';

const PAGE = 1000;
const MAX_PAGES = 5;

export interface FeedProfile {
  natives: readonly Interval[];
  calendar: Calendar;
  // The provider builds live bars of any size itself (from trades), so only history needs resampling.
  liveAnyInterval?: boolean;
}

export function resample(base: Candle[], interval: Interval, calendar: Calendar): Candle[] {
  const out: Candle[] = [];
  let bar: Candle | null = null;
  for (const c of base) {
    const start = periodStart(c.time, interval, calendar);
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

function merge(parts: Iterable<Candle>, time: number): Candle | null {
  let first: Candle | null = null;
  let last: Candle | null = null;
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  for (const c of parts) {
    if (!first || c.time < first.time) first = c;
    if (!last || c.time > last.time) last = c;
    high = Math.max(high, c.high);
    low = Math.min(low, c.low);
    volume += c.volume;
  }
  return first && last ? { time, open: first.open, high, low, close: last.close, volume } : null;
}

export class ResamplingFeed implements DataFeed {
  private readonly formingParts = new Map<string, Candle[]>();

  constructor(
    private readonly inner: DataFeed,
    private readonly profile: FeedProfile,
  ) {}

  supportsInterval(_symbol: string, interval: Interval) {
    return baseInterval(interval, this.profile.natives) !== null;
  }

  private baseFor(interval: Interval) {
    const base = baseInterval(interval, this.profile.natives);
    if (!base) throw new FeedError('not-found', `${intervalLabel(interval)} bars aren't available for this market.`);
    return base;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number } = {}) {
    const base = this.baseFor(interval);
    if (base === interval) return this.inner.fetchCandles(symbol, interval, opts);
    const { calendar } = this.profile;
    const limit = opts.limit ?? PAGE;
    const factor = Math.max(1, Math.round(intervalMs(interval) / intervalMs(base)));
    const pages = Math.min(MAX_PAGES, Math.ceil(((limit + 1) * factor) / PAGE));
    const { rows, exhausted } = await this.fetchBase(symbol, base, pages, opts.endTime);
    let bars = resample(rows, interval, calendar);
    // The oldest bucket is cut off at the page boundary unless it starts exactly there or nothing older exists.
    if (!exhausted && bars.length && bars[0].time < rows[0].time) bars = bars.slice(1);
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      this.formingParts.set(`${symbol}|${interval}`, rows.filter((r) => r.time >= forming.time));
    }
    return bars.slice(-limit);
  }

  // When the provider fills whole pages, the pages after the first are requested in parallel at end times one
  // page-span apart: where the market has gaps a page reaches further back than one span, so pages can overlap but
  // never leave holes, and overlaps are dropped. Providers that return short pages (Alpaca splits responses by time)
  // are walked one page at a time from the oldest bar received. Only an empty page proves there is no older data.
  private async fetchBase(symbol: string, base: Interval, pages: number, endTime?: number) {
    const first = await this.inner.fetchCandles(symbol, base, { endTime, limit: PAGE });
    if (first.length === 0) return { rows: first, exhausted: true };
    if (pages === 1) return { rows: first, exhausted: false };
    if (first.length < PAGE) {
      let rows = first;
      for (let p = 1; p < pages; p++) {
        const older = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit: PAGE });
        if (older.length === 0) return { rows, exhausted: true };
        rows = older.concat(rows);
      }
      return { rows, exhausted: false };
    }
    const span = PAGE * intervalMs(base);
    const older = await Promise.all(
      Array.from({ length: pages - 1 }, (_, k) =>
        this.inner.fetchCandles(symbol, base, { endTime: first[0].time - 1 - k * span, limit: PAGE }),
      ),
    );
    const all = older.reverse().flat().concat(first).sort((a, b) => a.time - b.time);
    const rows = all.filter((c, i) => i === 0 || c.time !== all[i - 1].time);
    return { rows, exhausted: older.some((page) => page.length === 0) };
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ) {
    const base = baseInterval(interval, this.profile.natives);
    if (!base) return () => {};
    if (base === interval || this.profile.liveAnyInterval) {
      return this.inner.subscribeCandles(symbol, interval, onCandle, onState, seed);
    }
    const { calendar } = this.profile;
    const parts = new Map<number, Candle>();
    let bucket = -Infinity;
    let synced = false;
    let closed = false;
    let wasOpen = false;
    const pending: Candle[] = [];

    const add = (c: Candle) => {
      const start = periodStart(c.time, interval, calendar);
      if (start < bucket) return false;
      if (start > bucket) {
        parts.clear();
        bucket = start;
      }
      parts.set(c.time, c);
      return true;
    };
    const emit = () => {
      const bar = merge(parts.values(), bucket);
      if (bar) onCandle(bar);
    };
    // Rebuilds the forming bar from the provider's own history: on start, and after a reconnect, when base bars
    // that closed while we were offline would otherwise be missing or stale. Stream updates that arrive meanwhile
    // are queued and applied on top, since they are newer.
    const sync = async () => {
      const factor = Math.max(1, Math.round(intervalMs(interval) / intervalMs(base)));
      try {
        const recent = await this.inner.fetchCandles(symbol, base, { limit: Math.min(PAGE, factor) });
        if (closed) return;
        recent.forEach(add);
      } catch {
        if (closed) return;
      }
      synced = true;
      pending.splice(0).forEach(add);
      emit();
    };

    const cached = this.formingParts.get(`${symbol}|${interval}`);
    if (seed && cached?.length && periodStart(cached[0].time, interval, calendar) === seed.time) {
      cached.forEach(add);
      synced = true;
    } else {
      void sync();
    }

    const unsubscribe = this.inner.subscribeCandles(
      symbol,
      base,
      (c) => {
        if (!synced) pending.push(c);
        else if (add(c)) emit();
      },
      (state) => {
        onState?.(state);
        if (state !== 'open') return;
        if (wasOpen) {
          synced = false;
          void sync();
        }
        wasOpen = true;
      },
    );
    return () => {
      closed = true;
      unsubscribe();
    };
  }

  sessions(symbol: string, from: number, to: number) {
    return this.inner.sessions ? this.inner.sessions(symbol, from, to) : Promise.resolve(null);
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.inner.subscribeTickers(symbols, onTick);
  }

  searchSymbols(query: string): Promise<SymbolInfo[]> {
    return this.inner.searchSymbols(query);
  }

  screen(market: Market, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    return this.inner.screen?.(market, onRows, onState) ?? null;
  }
}
