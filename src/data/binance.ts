import { BinanceStreams } from './binanceStreams.ts';
import { fetchFutures } from './binanceFutures.ts';
import { FormingBar } from './formingBar.ts';
import type { ScreenerListener, ScreenerMarket } from './screener.ts';
import {
  CRYPTO_EXCHANGE,
  isPerpetual,
  pairOf,
  perpetualTicker,
  symbolId,
  tickerOf,
  type SymbolInfo,
} from './symbols.ts';
import {
  FeedError,
  type Candle,
  type ConnectionState,
  type DataFeed,
  type MarketExtras,
  type DerivativeKind,
  type Footprint,
  type Funding,
  type Interval,
  type Liquidation,
  type LiveBook,
  type OrderBook,
  type Ticker,
} from './types.ts';

export const BINANCE_INTERVALS = ['1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY'];

// Open time, OHLC, volume, close time, quote volume, trade count, taker buy volume, …
type RawKline = [number, string, string, string, string, string, number, string, number, string, ...unknown[]];

interface KlineEvent {
  k: { t: number; T: number; L: number; x: boolean; o: string; h: string; l: string; c: string; v: string; V: string };
}

interface AggTradeEvent {
  p: string;
  T: number;
  l: number;
}

interface MiniTickerEvent {
  s: string;
  c: string;
  o: string;
  v: string;
}

type Stream = <T>(name: string, onMessage: (data: T) => void, onState?: (s: ConnectionState) => void) => () => void;

const MINUTE = 60_000;
const LOAD_RETRY_MS = 5000;

const limited = () => new FeedError('busy', 'Binance asked for a pause. Retrying shortly.', 429);

// Binance's own weight count is in a header browsers can't read, so it's tallied here. After a 429 or 418
// everything waits, since asking on regardless gets the IP banned.
export class WeightMeter {
  private minute = 0;
  private used = 0;
  private pausedUntil = 0;
  private readonly budget: number;
  private readonly now: () => number;

  constructor(budget: number, now = Date.now) {
    this.budget = budget;
    this.now = now;
  }

  take(weight: number, background: boolean) {
    const now = this.now();
    if (now < this.pausedUntil) {
      throw limited();
    }
    const minute = Math.floor(now / MINUTE);
    if (minute !== this.minute) {
      [this.minute, this.used] = [minute, 0];
    }
    if (background && this.used + weight > this.budget) {
      throw new FeedError('busy', 'Skipped while Binance requests are busy.');
    }
    this.used += weight;
  }

  pause(retryAfterSeconds: number) {
    const now = this.now();
    this.pausedUntil = Math.max(now + retryAfterSeconds * 1000, (Math.floor(now / MINUTE) + 1) * MINUTE);
  }
}

interface Venue {
  rest: string;
  stream: Stream;
  depthStream: Stream;
  meter: WeightMeter;
  klinesWeight: (limit: number) => number;
  ticker: (pair: string) => string;
  tradesWeight: number;
  depthWeight: number;
  allTickersWeight: number;
  footprintPages: number;
}

function streamsAt(url: string): Stream {
  const streams = typeof WebSocket === 'undefined' ? null : new BinanceStreams(url);
  return (name, onMessage, onState) => (streams ? streams.subscribe(name, onMessage, onState) : () => {});
}

const spotStream = streamsAt('wss://stream.binance.com:9443/stream');

const SPOT: Venue = {
  rest: 'https://api.binance.com/api/v3',
  stream: spotStream,
  depthStream: spotStream,
  meter: new WeightMeter(3000),
  klinesWeight: () => 2,
  ticker: (pair) => pair,
  tradesWeight: 4,
  depthWeight: 50,
  allTickersWeight: 80,
  footprintPages: 150,
};

// Futures streams are split by path, order books on /public and the rest on /market. The wrong path accepts a
// subscription but sends nothing.
const FUTURES: Venue = {
  rest: 'https://fapi.binance.com/fapi/v1',
  stream: streamsAt('wss://fstream.binance.com/market/stream'),
  depthStream: streamsAt('wss://fstream.binance.com/public/stream'),
  meter: new WeightMeter(1200),
  klinesWeight: (limit) => (limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10),
  ticker: perpetualTicker,
  tradesWeight: 20,
  depthWeight: 20,
  allTickersWeight: 40,
  footprintPages: 40,
};

interface ForceOrder {
  S: 'BUY' | 'SELL';
  ap: string;
  z: string;
  T: number;
}

const venueOf = (symbol: string) => (isPerpetual(tickerOf(symbol)) ? FUTURES : SPOT);
const pairFor = (symbol: string) => pairOf(tickerOf(symbol));

const metered = (venue: Venue, weight: number, background: boolean) => async (url: string) => {
  venue.meter.take(weight, background);
  const res = await fetch(url);
  if (res.status === 429 || res.status === 418) {
    venue.meter.pause(Number(res.headers.get('retry-after')) || 0);
  }
  return res;
};

const ticker = (id: string, price: number, open: number, volume: number): Ticker => ({
  symbol: id,
  price,
  change: price - open,
  changePct: open ? ((price - open) / open) * 100 : 0,
  volume,
});

interface FuturesContract {
  symbol: string;
  status: string;
  contractType: string;
}

// Delisted perpetuals keep a ticker for a while, and dated futures share the exchange.
async function perpetualContracts() {
  const { symbols } = await getJson<{ symbols: FuturesContract[] }>(FUTURES, 'exchangeInfo', 1);
  const out = new Map<string, { tradfi: boolean }>();
  for (const c of symbols) {
    if (c.status === 'TRADING' && (c.contractType === 'PERPETUAL' || c.contractType === 'TRADIFI_PERPETUAL')) {
      out.set(c.symbol, { tradfi: c.contractType === 'TRADIFI_PERPETUAL' });
    }
  }
  return out;
}

async function getJson<T>(venue: Venue, path: string, weight: number) {
  const res = await metered(venue, weight, false)(`${venue.rest}/${path}`);
  if (!res.ok) {
    throw new Error(`Binance ${res.status}`);
  }
  return (await res.json()) as T;
}

export const binanceReachable = () => fetch(`${SPOT.rest}/ping`).then((r) => r.ok, () => false);

function whenLoaded<T>(load: () => Promise<T>, start: (module: T) => () => void) {
  let closed = false;
  let stop = () => {};
  let retry: ReturnType<typeof setTimeout> | undefined;
  const attempt = () =>
    void load().then(
      (module) => {
        if (!closed) {
          stop = start(module);
        }
      },
      () => {
        if (!closed) {
          retry = setTimeout(attempt, LOAD_RETRY_MS);
        }
      },
    );
  attempt();
  return () => {
    closed = true;
    clearTimeout(retry);
    stop();
  };
}

export class BinanceFeed implements DataFeed, MarketExtras {
  private tickers: Promise<string[]> | null = null;

  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number; background?: boolean } = {}) {
    const venue = venueOf(symbol);
    const limit = opts.limit ?? 1000;
    const params = new URLSearchParams({ symbol: pairFor(symbol), interval, limit: String(limit) });
    if (opts.endTime !== undefined) {
      params.set('endTime', String(opts.endTime));
    }
    const res = await metered(venue, venue.klinesWeight(limit), !!opts.background)(`${venue.rest}/klines?${params}`);
    if (res.status === 429 || res.status === 418) {
      throw limited();
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { msg?: string } | null;
      const kind = res.status === 400 ? 'not-found' : 'unavailable';
      throw new FeedError(kind, `Binance: ${body?.msg ?? `HTTP ${res.status}`}`, res.status);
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
    const venue = venueOf(symbol);
    const pair = pairFor(symbol).toLowerCase();
    const forming = new FormingBar(onCandle);
    const stopBars = venue.stream(
      `${pair}@kline_${interval}`,
      ({ k }: KlineEvent) =>
        forming.push({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, buyVolume: +k.V }, k.T, k.L, k.x),
      onState,
    );
    const stopTrades = venue.stream(`${pair}@aggTrade`, (t: AggTradeEvent) => forming.trade(+t.p, t.T, t.l));
    return () => {
      stopBars();
      stopTrades();
      forming.cancel();
    };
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
      void getJson<{ lastPrice: string; openPrice: string; volume: string }>(FUTURES, `ticker/24hr?symbol=${pair}`, 1).then(
        (t) => emit([ticker(symbolId(CRYPTO_EXCHANGE, perpetualTicker(pair)), +t.lastPrice, +t.openPrice, +t.volume)]),
        () => {},
      );
    }
    const sockets = [...spot.map((pair) => [SPOT, pair] as const), ...futures.map((pair) => [FUTURES, pair] as const)].map(
      ([venue, pair]) =>
        venue.stream(`${pair.toLowerCase()}@miniTicker`, (msg: MiniTickerEvent) =>
          onTick(ticker(symbolId(CRYPTO_EXCHANGE, venue.ticker(msg.s)), +msg.c, +msg.o, +msg.v)),
        ),
    );
    return () => {
      closed = true;
      sockets.forEach((unsubscribe) => unsubscribe());
    };
  }

  screen(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    if (market === 'us') {
      return null;
    }
    const venue = market === 'perps' ? FUTURES : SPOT;
    const deps = {
      fetch: metered(venue, venue.allTickersWeight, false),
      stream: venue.stream,
      rest: venue.rest,
      ticker: venue.ticker,
      ...(venue === FUTURES ? { contracts: perpetualContracts } : {}),
    };
    onState?.('connecting');
    return whenLoaded(
      () => import('./binanceScreener.ts'),
      ({ startBinanceScreener }) => startBinanceScreener(deps, onRows, onState),
    );
  }

  trades(symbol: string) {
    const venue = venueOf(symbol);
    return { fetch: metered(venue, venue.tradesWeight, false), stream: venue.stream, rest: venue.rest, pair: pairFor(symbol) };
  }

  footprint(symbol: string, interval: Interval, since: number, onChange: (f: Footprint) => void, onState?: (s: ConnectionState) => void) {
    const venue = venueOf(symbol);
    const deps = { fetch: metered(venue, venue.tradesWeight, true), stream: venue.stream, rest: venue.rest, pages: venue.footprintPages };
    return whenLoaded(
      () => import('./binanceFootprint.ts'),
      ({ startFootprint }) => startFootprint(deps, pairFor(symbol), interval, since, onChange, onState),
    );
  }

  liquidations(symbol: string, onLiquidation: (l: Liquidation) => void) {
    if (!isPerpetual(tickerOf(symbol))) {
      return null;
    }
    // Binance reports at most one liquidation per symbol a second, the latest, so busy moves are undercounted.
    return FUTURES.stream<{ o: ForceOrder }>(`${pairFor(symbol).toLowerCase()}@forceOrder`, ({ o }) =>
      onLiquidation({ time: o.T, price: Number(o.ap), quantity: Number(o.z), long: o.S === 'SELL' }),
    );
  }

  orderBook(symbol: string, onBook: (book: OrderBook) => void, live?: LiveBook) {
    const venue = venueOf(symbol);
    const deps = { fetch: metered(venue, venue.depthWeight, false), stream: venue.depthStream, rest: venue.rest };
    return whenLoaded(
      () => import('./binanceBook.ts'),
      ({ startOrderBook }) => startOrderBook(deps, pairFor(symbol), onBook, live),
    );
  }

  funding(symbol: string, onFunding: (f: Funding) => void) {
    if (!isPerpetual(tickerOf(symbol))) {
      return null;
    }
    return FUTURES.stream<{ r: string; T: number }>(`${pairFor(symbol).toLowerCase()}@markPrice`, (m) =>
      onFunding({ rate: Number(m.r), next: m.T }),
    );
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    return fetchFutures(pairFor(symbol), kind, interval, from, to, Date.now(), metered(FUTURES, 1, false));
  }

  async stockTokens(): Promise<string[]> {
    const res = await fetch('/api/crypto/stock-tokens').catch(() => null);
    const tokens: unknown = res?.ok ? await res.json().catch(() => null) : null;
    return Array.isArray(tokens) ? (tokens as string[]) : [];
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    this.tickers ??= this.listTickers().catch((e: unknown) => {
      this.tickers = null;
      throw e;
    });
    const q = query.trim().toUpperCase();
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

  private async listTickers() {
    const [spot, futures] = await Promise.allSettled([
      getJson<{ symbol: string }[]>(SPOT, 'ticker/price', 4),
      getJson<{ symbol: string }[]>(FUTURES, 'ticker/price', 2),
    ]);
    if (spot.status === 'rejected') {
      throw spot.reason;
    }
    const perps = futures.status === 'fulfilled' ? futures.value.filter((r) => !r.symbol.includes('_')).map((r) => perpetualTicker(r.symbol)) : [];
    return [...spot.value.map((r) => r.symbol), ...perps].sort();
  }

  private async spotSnapshot(pairs: string[]) {
    const rows = await getJson<{ symbol: string; lastPrice: string; openPrice: string; volume: string }[]>(
      SPOT,
      `ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(pairs))}`,
      pairs.length <= 20 ? 2 : pairs.length <= 100 ? 40 : 80,
    );
    return rows.map((r) => ticker(symbolId(CRYPTO_EXCHANGE, r.symbol), +r.lastPrice, +r.openPrice, +r.volume));
  }
}
