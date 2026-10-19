import type { StockStatus, WireAsset, WireBar, WireQuote, WireSession, WireTrade } from '../../shared/stocks';
import { TradeAggregator } from './aggregate';
import { serverStream, type ServerStream } from './serverStream';
import type { ScreenerListener } from './screener';
import { startStocksScreener } from './stocksScreener';
import { newYorkTime } from './sessions';
import { symbolId, tickerOf, type Market, type SymbolInfo } from './symbols';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
  type Ticker,
  type TradingSession,
} from './types';

async function json<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  const kind = res.status === 400 || res.status === 404 || res.status === 422 ? 'not-found' : 'unavailable';
  throw new FeedError(kind, body?.error ?? `US stocks request failed (${res.status})`);
}

export interface StockProblem {
  message: string;
  connect: boolean;
}

export class StocksFeed implements DataFeed {
  private statusRequest: Promise<StockStatus> | null = null;

  private readonly calendars = new Map<number, Promise<TradingSession[]>>();

  constructor(
    private readonly base = '/api/us',
    private readonly events: ServerStream = serverStream,
  ) {}

  screen(market: Market, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    if (market !== 'us') return null;
    return startStocksScreener({ fetch: (url) => fetch(url), url: `${this.base}/screener` }, onRows, onState);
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
      days = fetch(`${this.base}/calendar?year=${year}`)
        .then((r) => json<WireSession[]>(r))
        .then((list) =>
          list.map((s) => ({
            preOpen: newYorkTime(s.d, s.pre),
            open: newYorkTime(s.d, s.o),
            close: newYorkTime(s.d, s.c),
            postClose: newYorkTime(s.d, s.post),
          })),
        );
      days.catch(() => this.calendars.delete(year));
      this.calendars.set(year, days);
    }
    return days;
  }

  status(fresh = false) {
    if (fresh) this.statusRequest = null;
    this.statusRequest ??= fetch(`${this.base}/status`)
      .then((r) => json<StockStatus>(r))
      .catch(() => ({ configured: false }));
    return this.statusRequest;
  }

  async problem(): Promise<StockProblem | null> {
    const s = await this.status(true);
    if (!s.configured) return { message: 'US stocks are not connected yet.', connect: true };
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

  async fetchCandles(symbol: string, interval: Interval, opts: Pick<CandleRequest, 'endTime' | 'limit' | 'background'> = {}) {
    const params = new URLSearchParams({ symbol: tickerOf(symbol), interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) params.set('end', String(opts.endTime));
    if (opts.background) params.set('background', '1');
    const res = await fetch(`${this.base}/bars?${params}`);
    if (res.status === 204) throw new FeedError('busy', 'Skipped while US stock data is busy.');
    const bars = await json<WireBar[]>(res);
    return bars.map((b): Candle => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ) {
    const aggregator = new TradeAggregator(interval, seed);
    const ticker = tickerOf(symbol);
    return this.stream('chart', [ticker], onState, {
      trades: (trades: WireTrade[]) => {
        let latest: Candle | null = null;
        for (const t of trades) if (t.s === ticker) latest = aggregator.add(t.p, t.v, t.t) ?? latest;
        if (latest) onCandle(latest);
      },
    });
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) return () => {};
    const ids = new Map(symbols.map((id) => [tickerOf(id), id]));
    return this.stream('watch', [...ids.keys()], undefined, {
      quotes: (quotes: WireQuote[]) => {
        for (const q of quotes) {
          const id = ids.get(q.s);
          if (!id) continue;
          const changePct = q.pc ? ((q.p - q.pc) / q.pc) * 100 : 0;
          onTick({ symbol: id, price: q.p, change: q.p - q.pc, changePct, regularClose: q.rc, time: q.t, extended: q.x, delayed: q.dl === 1 });
        }
      },
    });
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    if (!(await this.status()).configured) return [];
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
