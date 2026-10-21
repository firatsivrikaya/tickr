import { UTC_CALENDAR, baseInterval, intervalLabel, intervalMs, periodStart, type Calendar, type Interval } from './intervals.ts';
import type { ScreenerListener, ScreenerMarket } from './screener.ts';
import type { SymbolInfo } from './symbols.ts';
import { marketSessions, sessionDay, type MarketHours } from './marketSessions.ts';
import { groupBars, isIntraday, regularBase, resampleRegular, sessionBucket } from './regularHours.ts';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type DerivativeKind,
  addBuyVolume,
  type ExchangeZone,
  type Footprint,
  type Funding,
  type Liquidation,
  type OrderBook,
  type Ticker,
  type TradingSession,
} from './types.ts';

const PAGE = 1000;
// The most base bars one chart load asks for, however big the provider's pages are.
const MAX_ROWS = 5000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
// Session days are built from hours: every market's sessions open and close on the hour.
const SESSION_BASE: Interval = '1h';

export interface FeedProfile {
  natives: readonly Interval[];
  calendar: Calendar;
  zone: ExchangeZone;
  // The provider builds live bars of any size itself (from trades), so only history needs resampling.
  liveAnyInterval?: boolean;
  // The most base bars one request may ask for. Latency, not size, dominates a request, so a provider that serves
  // big pages loads a resampled chart in one round trip instead of several in a row.
  page?: number;
  // The hours of the market a round-the-clock contract stands in for. Its bars then follow that market's sessions.
  hours?: (symbol: string) => MarketHours | undefined;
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
      bar.buyVolume = addBuyVolume(bar.buyVolume, c.buyVolume);
    } else {
      bar = { time: start, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, buyVolume: c.buyVolume };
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
  let buyVolume: number | undefined = 0;
  for (const c of parts) {
    if (!first || c.time < first.time) {
      first = c;
    }
    if (!last || c.time > last.time) {
      last = c;
    }
    high = Math.max(high, c.high);
    low = Math.min(low, c.low);
    volume += c.volume;
    buyVolume = addBuyVolume(buyVolume, c.buyVolume);
  }
  return first && last ? { time, open: first.open, high, low, close: last.close, volume, buyVolume } : null;
}

export class ResamplingFeed implements DataFeed {
  // Base bars of the newest bar from the latest history fetch, so a live subscription can start without refetching.
  private readonly formingParts = new Map<string, { rows: Candle[]; base: Interval; sessions?: TradingSession[] }>();

  private readonly inner: DataFeed;
  private readonly profile: FeedProfile;
  private readonly page: number;

  constructor(
    inner: DataFeed,
    profile: FeedProfile,
  ) {
    this.inner = inner;
    this.profile = profile;
    this.page = profile.page ?? PAGE;
  }

  supportsInterval(_symbol: string, interval: Interval) {
    return baseInterval(interval, this.profile.natives) !== null;
  }

  private baseFor(interval: Interval) {
    const base = baseInterval(interval, this.profile.natives);
    if (!base) {
      throw new FeedError('not-found', `${intervalLabel(interval)} bars aren't available for this market.`);
    }
    return base;
  }

  private regularHours(symbol: string, interval: Interval, request?: { regularHours?: boolean }) {
    if (!request?.regularHours) {
      return false;
    }
    return !!this.profile.hours?.(symbol) || (isIntraday(interval) && !!this.inner.sessions);
  }

  private sessionsOf(symbol: string, from: number, to: number): Promise<TradingSession[] | null> {
    const hours = this.profile.hours?.(symbol);
    if (hours) {
      return Promise.resolve(marketSessions(hours, from, to));
    }
    return this.inner.sessions ? this.inner.sessions(symbol, from, to) : Promise.resolve(null);
  }

  // Bars of a day or longer, one day per session, dated by the day each session closes on.
  private sessionDayBucket(interval: Interval, hours: MarketHours) {
    return (t: number) => {
      const day = sessionDay(hours, t);
      return Number.isNaN(day) ? NaN : periodStart(day * DAY, interval, UTC_CALENDAR);
    };
  }

  private async fetchSessionDays(symbol: string, interval: Interval, hours: MarketHours, opts: CandleRequest) {
    const limit = opts.limit ?? PAGE;
    const needed = (limit + 1) * Math.round(intervalMs(interval) / HOUR);
    const { rows, exhausted } = await this.fetchBase(symbol, SESSION_BASE, needed, opts);
    let days = groupBars(rows, this.sessionDayBucket('1d', hours));
    if (exhausted && this.profile.natives.includes('1d')) {
      // Past the provider's hourly history, its daily bars (UTC days) stand in for the sessions, weekends left out.
      const before = days[0]?.time ?? opts.endTime ?? Date.now();
      const older = await this.inner.fetchCandles(symbol, '1d', { endTime: before - 1, limit, background: opts.background });
      days = older.filter((c) => c.time < before && !Number.isNaN(sessionDay(hours, c.time + DAY / 2))).concat(days);
    }
    let bars = interval === '1d' ? days : resample(days, interval, UTC_CALENDAR);
    // The oldest bar is cut off at the page boundary.
    if (!exhausted && bars.length) {
      bars = bars.slice(1);
    }
    return bars.slice(-limit);
  }

  private async regularBaseFor(symbol: string, interval: Interval, around: number) {
    const recent = await this.sessionsOf(symbol, around - 14 * DAY, around + DAY);
    const session = recent?.[recent.length - 1];
    if (!session) {
      throw new FeedError('unavailable', 'The trading calendar is unavailable right now.');
    }
    const base = regularBase(interval, this.profile.natives, session.open - this.profile.calendar.dayStart(session.open));
    if (!base) {
      throw new FeedError('not-found', `${intervalLabel(interval)} regular-hours bars aren't available for this market.`);
    }
    return base;
  }

  private async fetchRegular(symbol: string, interval: Interval, opts: CandleRequest) {
    const ms = intervalMs(interval);
    const limit = opts.limit ?? PAGE;
    const base = await this.regularBaseFor(symbol, interval, opts.endTime ?? Date.now());
    const factor = Math.max(1, Math.round(ms / intervalMs(base)));
    const { rows, exhausted } = await this.fetchBase(symbol, base, (limit + 1) * factor, opts);
    if (rows.length === 0) {
      return [];
    }
    const sessions = (await this.sessionsOf(symbol, rows[0].time - DAY, rows[rows.length - 1].time + DAY)) ?? [];
    let bars = resampleRegular(rows, ms, sessions);
    const firstRegular = rows.find((r) => !Number.isNaN(sessionBucket(r.time, ms, sessions)));
    if (!exhausted && bars.length && firstRegular && bars[0].time < firstRegular.time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      const parts = rows.filter((r) => sessionBucket(r.time, ms, sessions) === forming.time);
      this.formingParts.set(`${symbol}|${interval}|rth`, { rows: parts, base, sessions });
    }
    return bars.slice(-limit);
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    if (this.regularHours(symbol, interval, opts)) {
      const hours = this.profile.hours?.(symbol);
      return hours && !isIntraday(interval)
        ? this.fetchSessionDays(symbol, interval, hours, opts)
        : this.fetchRegular(symbol, interval, opts);
    }
    const base = this.baseFor(interval);
    if (base === interval) {
      return this.inner.fetchCandles(symbol, interval, { endTime: opts.endTime, limit: opts.limit, background: opts.background });
    }
    const { calendar } = this.profile;
    const limit = opts.limit ?? PAGE;
    const factor = Math.max(1, Math.round(intervalMs(interval) / intervalMs(base)));
    const { rows, exhausted } = await this.fetchBase(symbol, base, (limit + 1) * factor, opts);
    let bars = resample(rows, interval, calendar);
    // The oldest bucket is cut off at the page boundary unless it starts exactly there or nothing older exists.
    if (!exhausted && bars.length && bars[0].time < rows[0].time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      this.formingParts.set(`${symbol}|${interval}`, { rows: rows.filter((r) => r.time >= forming.time), base });
    }
    return bars.slice(-limit);
  }

  // When the provider fills whole pages, the pages after the first are requested in parallel at end times one
  // page-span apart: where the market has gaps a page reaches further back than one span, so pages can overlap but
  // never leave holes, and overlaps are dropped. Providers that return short pages (Alpaca splits responses by time)
  // are walked one page at a time from the oldest bar received. Only an empty page proves there is no older data.
  private async fetchBase(symbol: string, base: Interval, needed: number, { endTime, background }: CandleRequest) {
    const { page } = this;
    const wanted = Math.min(needed, MAX_ROWS);
    const pages = Math.ceil(wanted / page);
    const first = await this.inner.fetchCandles(symbol, base, { endTime, limit: pages === 1 ? wanted : page, background });
    if (first.length === 0) {
      return { rows: first, exhausted: true };
    }
    if (pages === 1) {
      return { rows: first, exhausted: false };
    }
    if (first.length < page) {
      let rows = first;
      for (let p = 1; p < pages; p++) {
        const older = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit: page, background });
        if (older.length === 0) {
          return { rows, exhausted: true };
        }
        rows = older.concat(rows);
      }
      return { rows, exhausted: false };
    }
    const span = page * intervalMs(base);
    const older = await Promise.all(
      Array.from({ length: pages - 1 }, (_, k) =>
        this.inner.fetchCandles(symbol, base, { endTime: first[0].time - 1 - k * span, limit: page, background }),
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
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    if (this.regularHours(symbol, interval, request)) {
      const hours = this.profile.hours?.(symbol);
      if (hours && !isIntraday(interval)) {
        return this.followBase({
          symbol,
          base: SESSION_BASE,
          factor: Math.round(intervalMs(interval) / HOUR),
          bucketOf: this.sessionDayBucket(interval, hours),
          onCandle,
          onState,
          seed,
        });
      }
      return this.subscribeRegular(symbol, interval, onCandle, onState, seed);
    }
    const base = baseInterval(interval, this.profile.natives);
    if (!base) {
      return () => {};
    }
    if (base === interval || this.profile.liveAnyInterval) {
      return this.inner.subscribeCandles(symbol, interval, onCandle, onState, seed);
    }
    const { calendar } = this.profile;
    return this.followBase({
      symbol,
      base,
      factor: Math.max(1, Math.round(intervalMs(interval) / intervalMs(base))),
      bucketOf: (t) => periodStart(t, interval, calendar),
      cached: this.formingParts.get(`${symbol}|${interval}`)?.rows,
      onCandle,
      onState,
      seed,
    });
  }

  // Regular-hours bars are built from base bars on the client for history and live alike, so trades in extended
  // hours never touch them, whatever the provider does with its own live bars.
  private subscribeRegular(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ) {
    const ms = intervalMs(interval);
    const cached = this.formingParts.get(`${symbol}|${interval}|rth`);
    let sessions = cached?.sessions ?? [];
    let closed = false;
    let unsubscribe = () => {};
    const start = (base: Interval) => {
      if (closed) {
        return;
      }
      unsubscribe = this.followBase({
        symbol,
        base,
        factor: Math.max(1, Math.round(ms / intervalMs(base))),
        bucketOf: (t) => sessionBucket(t, ms, sessions),
        // A month of calendar ahead keeps a long-lived chart rolling into new sessions without refetching.
        prepare: async () => {
          const now = Date.now();
          const fresh = await this.sessionsOf(symbol, now - 3 * DAY, now + 30 * DAY);
          if (fresh?.length) {
            sessions = fresh;
          }
        },
        cached: cached?.rows,
        onCandle,
        onState,
        seed,
      });
    };
    if (cached) {
      start(cached.base);
    } else {
      void this.regularBaseFor(symbol, interval, Date.now()).then(start, () => {});
    }
    return () => {
      closed = true;
      unsubscribe();
    };
  }

  private followBase(o: {
    symbol: string;
    base: Interval;
    factor: number;
    // Start of the bar a base bar belongs to, or NaN for base bars that belong to none.
    bucketOf: (t: number) => number;
    prepare?: () => Promise<void>;
    cached?: Candle[];
    onCandle: (c: Candle) => void;
    onState?: (s: ConnectionState) => void;
    seed?: Candle;
  }) {
    const parts = new Map<number, Candle>();
    let bucket = -Infinity;
    let synced = false;
    let closed = false;
    let wasOpen = false;
    const pending: Candle[] = [];

    const add = (c: Candle) => {
      const start = o.bucketOf(c.time);
      if (Number.isNaN(start) || start < bucket) {
        return false;
      }
      if (start > bucket) {
        parts.clear();
        bucket = start;
      }
      parts.set(c.time, c);
      return true;
    };
    const emit = () => {
      const bar = merge(parts.values(), bucket);
      if (bar) {
        o.onCandle(bar);
      }
    };
    // Rebuilds the forming bar from the provider's own history: on start, and after a reconnect, when base bars
    // that closed while we were offline would otherwise be missing or stale. Stream updates that arrive meanwhile
    // are queued and applied on top, since they are newer.
    const sync = async () => {
      try {
        await o.prepare?.();
        const recent = await this.inner.fetchCandles(o.symbol, o.base, { limit: Math.min(PAGE, o.factor) });
        if (closed) {
          return;
        }
        recent.forEach(add);
      } catch {
        if (closed) {
          return;
        }
      }
      synced = true;
      pending.splice(0).forEach(add);
      emit();
    };

    if (o.seed && o.cached?.length && o.bucketOf(o.cached[0].time) === o.seed.time) {
      o.cached.forEach(add);
      synced = true;
      if (o.prepare) {
        void o.prepare().catch(() => {});
      }
    } else {
      void sync();
    }

    const unsubscribe = this.inner.subscribeCandles(
      o.symbol,
      o.base,
      (c) => {
        if (!synced) {
          pending.push(c);
        } else if (add(c)) {
          emit();
        }
      },
      (state) => {
        o.onState?.(state);
        if (state !== 'open') {
          return;
        }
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

  exchangeZone() {
    return this.profile.zone;
  }

  sessions(symbol: string, from: number, to: number) {
    return this.sessionsOf(symbol, from, to);
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.inner.subscribeTickers(symbols, onTick);
  }

  searchSymbols(query: string): Promise<SymbolInfo[]> {
    return this.inner.searchSymbols(query);
  }

  screen(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    return this.inner.screen?.(market, onRows, onState) ?? null;
  }

  fetchNews(symbol: string) {
    return this.inner.fetchNews?.(symbol) ?? Promise.resolve([]);
  }

  fetchEvents(symbol: string) {
    return this.inner.fetchEvents?.(symbol) ?? Promise.resolve([]);
  }

  footprint(symbol: string, interval: Interval, since: number, onChange: (f: Footprint) => void, onState?: (s: ConnectionState) => void) {
    return this.inner.footprint?.(symbol, interval, since, onChange, onState) ?? null;
  }

  liquidations(symbol: string, onLiquidation: (l: Liquidation) => void) {
    return this.inner.liquidations?.(symbol, onLiquidation) ?? null;
  }

  funding(symbol: string, onFunding: (f: Funding) => void) {
    return this.inner.funding?.(symbol, onFunding) ?? null;
  }

  orderBook(symbol: string, onBook: (book: OrderBook) => void) {
    return this.inner.orderBook?.(symbol, onBook) ?? null;
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    return this.inner.fetchDerivatives?.(symbol, kind, interval, from, to) ?? Promise.resolve([]);
  }
}
