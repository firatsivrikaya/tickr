import type { FundamentalSummary, Fundamentals } from '../../shared/fundamentals';
import type { StockStatus, WireActions, WireAsset, WireBar, WireQuote, WireSession, WireTrade } from '../../shared/stocks';
import { isIntraday } from './regularHours';
import { LiveBar, RegularSessions, TradeAggregator, settleDays } from './aggregate';
import { serverStream, type ServerStream } from './serverStream';
import { marketEvents } from './events';
import type { ScreenerListener, ScreenerMarket } from './screener';
import { startStocksScreener } from './stocksScreener';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { filingPoints } from './filings';
import { stockSession } from './sessions';
import { parseSymbol, symbolId, tickerOf, type SymbolInfo } from './symbols';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type FundamentalPoint,
  type MarketExtras,
  type Interval,
  type NewsStory,
  type Split,
  type Ticker,
  type TradingSession,
} from './types';

const NOT_CONNECTED = 'Connect a free Alpaca account to chart US stocks. No deposit is needed.';

async function json<T>(res: Response): Promise<T> {
  if (res.ok) {
    return (await res.json()) as T;
  }
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  const kind = res.status === 400 || res.status === 404 || res.status === 422 ? 'not-found' : 'unavailable';
  throw new FeedError(kind, body?.error ?? `US stocks request failed (${res.status})`);
}

const BATCHED = new Set<Interval>(['5m', '1h', '1d', '1w', '1M']);
export const batches = (interval: Interval) => BATCHED.has(interval);
const BATCH_WAIT_MS = 30;
const BATCH_SIZE = 100;

type Waiter = { resolve: (bars: Candle[]) => void; reject: (e: unknown) => void };
interface Batch {
  interval: Interval;
  limit: number;
  background: boolean;
  dividends: boolean;
  waiters: Map<string, Waiter[]>;
  timer: ReturnType<typeof setTimeout>;
}

const toCandle = (b: WireBar): Candle => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });

export interface StockProblem {
  message: string;
  connect: boolean;
}

export class StocksFeed implements DataFeed, MarketExtras {
  private statusRequest: Promise<StockStatus> | null = null;

  private readonly calendars = new Map<number, Promise<TradingSession[]>>();
  private readonly batches = new Map<string, Batch>();

  constructor(
    private readonly base = '/api/us',
    private readonly events: ServerStream = serverStream,
  ) {}

  screen(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    if (market !== 'us') {
      return null;
    }
    const deps = { fetch: (url: string) => fetch(url), url: `${this.base}/screener` };
    onState?.('connecting');
    return startStocksScreener(deps, onRows, onState);
  }

  async sessions(_symbol: string, from: number, to: number) {
    const first = new Date(from).getUTCFullYear();
    const last = new Date(to).getUTCFullYear();
    const years = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.calendar(first + i)));
    return years.flat().filter((s) => s.postClose >= from && s.preOpen <= to);
  }

  private calendar(year: number) {
    let days = this.calendars.get(year);
    if (!days) {
      const fetched = async () => {
        if (!(await this.status()).configured) {
          throw new FeedError('unavailable', NOT_CONNECTED);
        }
        const list = await json<WireSession[]>(await fetch(`${this.base}/calendar?year=${year}`));
        write(KEYS.calendar, { ...read<Record<number, WireSession[]>>(KEYS.calendar), [year]: list });
        return list;
      };
      const saved = read<Record<number, WireSession[]>>(KEYS.calendar)?.[year];
      if (saved && year >= new Date().getUTCFullYear()) {
        void fetched().catch(() => {});
      }
      days = (saved ? Promise.resolve(saved) : fetched()).then((list) => list.map(stockSession));
      days.catch(() => this.calendars.delete(year));
      this.calendars.set(year, days);
    }
    return days;
  }

  status(fresh = false) {
    if (fresh) {
      this.statusRequest = null;
    }
    this.statusRequest ??= fetch(`${this.base}/status`)
      .then((r) => json<StockStatus>(r))
      .catch(() => ({ configured: false }));
    return this.statusRequest;
  }

  async problem(): Promise<StockProblem | null> {
    const s = await this.status(true);
    if (!s.configured) {
      return { message: NOT_CONNECTED, connect: true };
    }
    return s.error ? { message: s.error, connect: s.error.includes('keys') } : null;
  }

  async connect(keyId: string, secret: string) {
    await json(
      await fetch(`${this.base}/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keyId, secret }),
      }),
    );
    this.statusRequest = null;
  }

  async disconnect() {
    await json(await fetch(`${this.base}/keys`, { method: 'DELETE' }));
    this.statusRequest = null;
  }

  async fetchCandles(
    symbol: string,
    interval: Interval,
    opts: Pick<CandleRequest, 'endTime' | 'limit' | 'background' | 'batch' | 'signal' | 'regularHours' | 'dividends'> = {},
  ) {
    if (!(await this.status()).configured) {
      throw new FeedError('unavailable', NOT_CONNECTED);
    }
    if ((opts.background || opts.batch) && opts.endTime === undefined && BATCHED.has(interval)) {
      return this.batched(tickerOf(symbol), interval, opts.limit ?? 1000, !!opts.background, !!opts.dividends);
    }
    const params = new URLSearchParams({ symbol: tickerOf(symbol), interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) {
      params.set('end', String(opts.endTime));
    }
    if (opts.background) {
      params.set('background', '1');
    }
    if (opts.regularHours) {
      params.set('hours', 'regular');
    }
    if (opts.dividends) {
      params.set('adjust', 'dividends');
    }
    const res = await fetch(`${this.base}/bars?${params}`, { signal: opts.signal });
    if (res.status === 204) {
      throw new FeedError('busy', 'Skipped while US stock data is busy.');
    }
    return (await json<WireBar[]>(res)).map(toCandle);
  }

  private batched(ticker: string, interval: Interval, limit: number, background: boolean, dividends: boolean) {
    return new Promise<Candle[]>((resolve, reject) => {
      const key = `${interval}|${limit}|${background}|${dividends}`;
      let batch = this.batches.get(key);
      if (!batch) {
        batch = { interval, limit, background, dividends, waiters: new Map(), timer: setTimeout(() => void this.sendBatch(key), BATCH_WAIT_MS) };
        this.batches.set(key, batch);
      }
      const list = batch.waiters.get(ticker);
      if (list) {
        list.push({ resolve, reject });
      } else {
        batch.waiters.set(ticker, [{ resolve, reject }]);
      }
      if (batch.waiters.size >= BATCH_SIZE) {
        clearTimeout(batch.timer);
        void this.sendBatch(key);
      }
    });
  }

  private async sendBatch(key: string) {
    const batch = this.batches.get(key);
    if (!batch) {
      return;
    }
    this.batches.delete(key);
    const { interval, limit, waiters } = batch;
    const params = new URLSearchParams({ symbols: [...waiters.keys()].join(','), interval, limit: String(limit) });
    if (batch.background) {
      params.set('background', '1');
    }
    if (batch.dividends) {
      params.set('adjust', 'dividends');
    }
    try {
      const res = await fetch(`${this.base}/bars/many?${params}`);
      if (res.status === 204) {
        throw new FeedError('busy', 'Skipped while US stock data is busy.');
      }
      const bars = await json<Record<string, WireBar[]>>(res);
      for (const [ticker, list] of waiters) {
        const candles = (bars[ticker] ?? []).map(toCandle);
        for (const w of list) {
          w.resolve(candles);
        }
      }
    } catch (e) {
      for (const list of waiters.values()) {
        for (const w of list) {
          w.reject(e);
        }
      }
    }
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'dividends'>,
  ) {
    const calendar = new RegularSessions((from, to) => this.sessions(symbol, from, to));
    const aggregator = new TradeAggregator(interval, seed, (t) => (isIntraday(interval) ? calendar.trading(t) : calendar.has(t)));
    const ticker = tickerOf(symbol);
    const latest = async () =>
      (await this.fetchCandles(symbol, interval, { limit: 1, regularHours: true, dividends: request?.dividends })).at(-1);
    const live = new LiveBar(aggregator, latest, onCandle);
    if (!seed) {
      live.catchUp();
    }
    let opened = false;
    const onStream = (state: ConnectionState) => {
      if (state === 'open') {
        if (opened) {
          live.catchUp();
        }
        opened = true;
      }
      onState?.(state);
    };
    const stopStream = this.stream('chart', [ticker], onStream, {
      trades: (trades: WireTrade[]) => live.trades(trades.filter((t) => t.s === ticker)),
    });
    const unsubscribe = () => {
      live.stop();
      stopStream();
    };
    if (isIntraday(interval)) {
      return unsubscribe;
    }
    const stopSettling = settleDays(calendar, async (live) => {
      const bar = await latest();
      if (bar && live()) {
        aggregator.settled(bar);
        onCandle(bar);
      }
    });
    return () => {
      stopSettling();
      unsubscribe();
    };
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) {
      return () => {};
    }
    const ids = new Map(symbols.map((id) => [tickerOf(id), id]));
    return this.stream('watch', [...ids.keys()], undefined, {
      quotes: (quotes: WireQuote[]) => {
        for (const q of quotes) {
          const id = ids.get(q.s);
          if (!id) {
            continue;
          }
          const changePct = q.pc ? ((q.p - q.pc) / q.pc) * 100 : 0;
          onTick({ symbol: id, price: q.p, change: q.p - q.pc, changePct, volume: q.v, regularClose: q.rc, time: q.t, extended: q.x, delayed: q.dl === 1 });
        }
      },
    });
  }

  // Alpaca's news covers stocks by ticker and crypto by its US-dollar pair (BTCUSDT's is BTCUSD).
  async fetchNews(symbol: string): Promise<NewsStory[]> {
    const { market, ticker } = parseSymbol(symbol);
    const base = market === 'crypto' ? /^(.+?)(USDT|USDC|FDUSD|USD)$/.exec(ticker)?.[1] : undefined;
    const key = market === 'us' ? ticker : base ? `${base}USD` : null;
    if (!key) {
      return [];
    }
    return json<NewsStory[]>(await fetch(`${this.base}/news?symbol=${encodeURIComponent(key)}`));
  }

  async fetchEvents(symbol: string) {
    const ticker = encodeURIComponent(tickerOf(symbol));
    const get = <T>(url: string) =>
      fetch(url)
        .then((r) => (r.ok && r.status !== 204 ? (r.json() as Promise<T>) : null))
        .catch(() => null);
    const [fundamentals, actions] = await Promise.all([
      get<Fundamentals>(`/api/fundamentals?symbol=${encodeURIComponent(symbol)}`),
      this.status().then((s) => (s.configured ? get<WireActions>(`${this.base}/actions?symbol=${ticker}`) : null)),
    ]);
    return marketEvents(fundamentals, actions);
  }

  async fetchFundamentalSummaries(symbols: string[]) {
    const res = await fetch(`/api/fundamentals/summary?symbols=${symbols.map(encodeURIComponent).join(',')}`);
    return json<Record<string, FundamentalSummary>>(res);
  }

  async fetchFundamentals(symbol: string): Promise<FundamentalPoint[]> {
    const res = await fetch(`/api/fundamentals?symbol=${encodeURIComponent(symbol)}`);
    if (res.status === 204) {
      return [];
    }
    const f = await json<Fundamentals>(res);
    return filingPoints(f.known);
  }

  async fetchSplits(symbols: string[]) {
    const tickers = new Map(symbols.map((s) => [tickerOf(s), s]));
    const res = await fetch(`${this.base}/splits?symbols=${encodeURIComponent([...tickers.keys()].join(','))}`);
    const found = await json<Record<string, WireActions['splits']>>(res);
    const out: Record<string, Split[]> = {};
    for (const [ticker, splits] of Object.entries(found)) {
      out[tickers.get(ticker) ?? ticker] = splits.map((s) => ({ date: s.d, ratio: s.to / s.from }));
    }
    return out;
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    if (!(await this.status()).configured) {
      return [];
    }
    const assets = await json<WireAsset[]>(await fetch(`${this.base}/search?q=${encodeURIComponent(query.trim())}`));
    return assets.map((a) => ({ id: symbolId(a.x, a.s), ticker: a.s, exchange: a.x, market: 'us', name: a.n }));
  }

  private stream(
    kind: 'chart' | 'watch',
    tickers: string[],
    onState: ((s: ConnectionState) => void) | undefined,
    handlers: Record<string, (data: never) => void>,
  ) {
    const release = this.events.want(kind, tickers);
    const off = Object.entries(handlers).map(([event, handle]) => this.events.on(event, handle));
    const offState = onState ? this.events.onState(onState) : () => {};
    return () => {
      release();
      off.forEach((stop) => stop());
      offState();
    };
  }
}

export const dividendAdjusted = (stocks: StocksFeed): DataFeed => ({
  fetchCandles: (symbol, interval, opts) => stocks.fetchCandles(symbol, interval, { ...opts, dividends: true }),
  subscribeCandles: (symbol, interval, onCandle, onState, seed) =>
    stocks.subscribeCandles(symbol, interval, onCandle, onState, seed, { dividends: true }),
  subscribeTickers: (symbols, onTick) => stocks.subscribeTickers(symbols, onTick),
  sessions: (symbol, from, to) => stocks.sessions(symbol, from, to),
  searchSymbols: (query) => stocks.searchSymbols(query),
});
