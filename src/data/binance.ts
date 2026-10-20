import { BinanceStreams } from './binanceStreams.ts';
import { startLoaded, type ScreenerListener } from './screener.ts';
import {
  CRYPTO_EXCHANGE,
  isPerpetual,
  pairOf,
  perpetualTicker,
  symbolId,
  tickerOf,
  type Market,
  type SymbolInfo,
} from './symbols.ts';
import {
  FeedError,
  type Candle,
  type ConnectionState,
  type DataFeed,
  type DerivativeKind,
  type Footprint,
  type Interval,
  type Ticker,
} from './types.ts';

export const BINANCE_INTERVALS = ['1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY'];

// Open time, OHLC, volume, close time, quote volume, trade count, taker buy volume, …
type RawKline = [number, string, string, string, string, string, number, string, number, string, ...unknown[]];

interface KlineEvent {
  k: { t: number; o: string; h: string; l: string; c: string; v: string; V: string };
}

interface MiniTickerEvent {
  s: string;
  c: string;
  o: string;
}

type Stream = <T>(name: string, onMessage: (data: T) => void, onState?: (s: ConnectionState) => void) => () => void;

interface Venue {
  rest: string;
  stream: Stream;
  // Ticker of a pair on this venue: the pair itself on spot, with the perpetual suffix on futures.
  ticker: (pair: string) => string;
  // Pages of trades a footprint may fetch going back: futures charge five times spot's weight per page against a
  // budget less than half the size.
  footprintPages: number;
}

function streamsAt(url: string): Stream {
  const streams = typeof WebSocket === 'undefined' ? null : new BinanceStreams(url);
  return (name, onMessage, onState) => (streams ? streams.subscribe(name, onMessage, onState) : () => {});
}

const SPOT: Venue = {
  rest: 'https://api.binance.com/api/v3',
  stream: streamsAt('wss://stream.binance.com:9443/stream'),
  ticker: (pair) => pair,
  footprintPages: 150,
};

// Futures market data streams moved to the /market path; the old one still accepts subscriptions but sends nothing.
const FUTURES: Venue = {
  rest: 'https://fapi.binance.com/fapi/v1',
  stream: streamsAt('wss://fstream.binance.com/market/stream'),
  ticker: perpetualTicker,
  footprintPages: 40,
};

const venueOf = (symbol: string) => (isPerpetual(tickerOf(symbol)) ? FUTURES : SPOT);
const pairFor = (symbol: string) => pairOf(tickerOf(symbol));

const ticker = (id: string, price: number, open: number): Ticker => ({
  symbol: id,
  price,
  change: price - open,
  changePct: open ? ((price - open) / open) * 100 : 0,
});

async function getJson<T>(url: string) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Binance ${res.status}`);
  }
  return (await res.json()) as T;
}

export class BinanceFeed implements DataFeed {
  private tickers: Promise<string[]> | null = null;

  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number } = {}) {
    const params = new URLSearchParams({ symbol: pairFor(symbol), interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) {
      params.set('endTime', String(opts.endTime));
    }
    const res = await fetch(`${venueOf(symbol).rest}/klines?${params}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { msg?: string } | null;
      throw new FeedError(res.status === 400 ? 'not-found' : 'unavailable', `Binance: ${body?.msg ?? `HTTP ${res.status}`}`);
    }
    const rows = (await res.json()) as RawKline[];
    return rows.map(
      (r): Candle => ({ time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], buyVolume: +r[9] }),
    );
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    return venueOf(symbol).stream(
      `${pairFor(symbol).toLowerCase()}@kline_${interval}`,
      (msg: KlineEvent) => {
        const k = msg.k;
        onCandle({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, buyVolume: +k.V });
      },
      onState,
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) {
      return () => {};
    }
    let closed = false;
    const emit = (tickers: Ticker[]) => {
      if (!closed) {
        tickers.forEach(onTick);
      }
    };
    const spot = symbols.filter((s) => venueOf(s) === SPOT).map(pairFor);
    const futures = symbols.filter((s) => venueOf(s) === FUTURES).map(pairFor);
    if (spot.length) {
      void this.spotSnapshot(spot).then(emit, () => {});
    }
    // Futures' 24-hour ticker takes one symbol per request (or all at forty times the weight).
    for (const pair of futures) {
      void getJson<{ lastPrice: string; openPrice: string }>(`${FUTURES.rest}/ticker/24hr?symbol=${pair}`).then(
        (t) => emit([ticker(symbolId(CRYPTO_EXCHANGE, perpetualTicker(pair)), +t.lastPrice, +t.openPrice)]),
        () => {},
      );
    }
    const sockets = [...spot.map((pair) => [SPOT, pair] as const), ...futures.map((pair) => [FUTURES, pair] as const)].map(
      ([venue, pair]) =>
        venue.stream(`${pair.toLowerCase()}@miniTicker`, (msg: MiniTickerEvent) =>
          onTick(ticker(symbolId(CRYPTO_EXCHANGE, venue.ticker(msg.s)), +msg.c, +msg.o)),
        ),
    );
    return () => {
      closed = true;
      sockets.forEach((unsubscribe) => unsubscribe());
    };
  }

  screen(market: Market, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    if (market !== 'crypto') {
      return null;
    }
    const load = () =>
      import('./binanceScreener.ts').then(({ startBinanceScreener }) =>
        startBinanceScreener.bind(null, { fetch: (url) => fetch(url), stream: SPOT.stream, rest: SPOT.rest }),
      );
    return startLoaded(load, onRows, onState);
  }

  footprint(symbol: string, interval: Interval, since: number, onChange: (f: Footprint) => void, onState?: (s: ConnectionState) => void) {
    let stop: (() => void) | null = null;
    let stopped = false;
    const venue = venueOf(symbol);
    import('./binanceFootprint.ts').then(
      ({ startFootprint }) => {
        if (!stopped) {
          const deps = { fetch: (url: string) => fetch(url), stream: venue.stream, rest: venue.rest, pages: venue.footprintPages };
          stop = startFootprint(deps, pairFor(symbol), interval, since, onChange, onState);
        }
      },
      () => {
        if (!stopped) {
          onState?.('closed');
        }
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    // Only futures indicators need this, so it loads with the first of them.
    return import('./binanceFutures.ts').then(({ fetchFutures }) => fetchFutures(pairFor(symbol), kind, interval, from, to));
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    this.tickers ??= this.listTickers().catch((e: unknown) => {
      this.tickers = null;
      throw e;
    });
    const q = query.trim().toUpperCase();
    // Spot first, its perpetual right after it.
    const rank = (t: string) => {
      const p = pairOf(t);
      const quote = QUOTES.findIndex((suffix) => p.endsWith(suffix));
      const base = quote < 0 ? p : p.slice(0, -QUOTES[quote].length);
      return (t.startsWith(q) ? 0 : 1000) + (base === q ? 0 : 100) + (quote < 0 ? QUOTES.length : quote) + (isPerpetual(t) ? 0.5 : 0);
    };
    const matches = (await this.tickers).filter((t) => t.includes(q));
    matches.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b));
    return matches.slice(0, 50).map((t) => ({
      id: symbolId(CRYPTO_EXCHANGE, t),
      ticker: t,
      exchange: CRYPTO_EXCHANGE,
      market: 'crypto',
      ...(isPerpetual(t) ? { note: 'Perpetual' } : {}),
    }));
  }

  // Spot pairs, and perpetuals when the futures exchange answers; dated futures (BTCUSDT_261225) are left out.
  private async listTickers() {
    const [spot, futures] = await Promise.allSettled([
      getJson<{ symbol: string }[]>(`${SPOT.rest}/ticker/price`),
      getJson<{ symbol: string }[]>(`${FUTURES.rest}/ticker/price`),
    ]);
    if (spot.status === 'rejected') {
      throw spot.reason;
    }
    const perps = futures.status === 'fulfilled' ? futures.value.filter((r) => !r.symbol.includes('_')).map((r) => perpetualTicker(r.symbol)) : [];
    return [...spot.value.map((r) => r.symbol), ...perps].sort();
  }

  private async spotSnapshot(pairs: string[]) {
    const rows = await getJson<{ symbol: string; lastPrice: string; openPrice: string }[]>(
      `${SPOT.rest}/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(pairs))}`,
    );
    return rows.map((r) => ticker(symbolId(CRYPTO_EXCHANGE, r.symbol), +r.lastPrice, +r.openPrice));
  }
}
