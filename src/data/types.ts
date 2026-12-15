import type { FundamentalSummary } from '../../shared/fundamentals.ts';
import type { Interval } from './intervals.ts';
import type { ScreenerListener, ScreenerMarket } from './screener.ts';
import type { Market, SymbolInfo } from './symbols.ts';

export type { Interval };

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // The part of the volume bought by takers (at the ask), where the source reports it; the rest was sold at the bid.
  buyVolume?: number;
}

export const addBuyVolume = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? undefined : a + b);

export interface Ticker {
  symbol: string;
  price: number;
  change: number;
  changePct: number;
  volume?: number;
  regularClose?: number;
  time?: number;
  extended?: 'pre' | 'post' | 'overnight';
  delayed?: boolean;
}

export type ConnectionState = 'connecting' | 'open' | 'closed';

export type ExchangeZone = 'utc' | 'new-york';

// One trading day: extended hours run from preOpen to open and from close to postClose. Overnight trading leading
// into the day runs from nightOpen to preOpen; where there is none, nightOpen is preOpen.
export interface TradingSession {
  nightOpen: number;
  preOpen: number;
  open: number;
  close: number;
  postClose: number;
}

export type FeedErrorKind = 'not-found' | 'network' | 'unavailable' | 'busy';

export class FeedError extends Error {
  readonly kind: FeedErrorKind;
  readonly status?: number;

  constructor(kind: FeedErrorKind, message: string, status?: number) {
    super(message);
    this.kind = kind;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export const feedErrorKind = (err: unknown): FeedErrorKind =>
  err instanceof FeedError ? err.kind : err instanceof TypeError ? 'network' : 'unavailable';

export interface CandleRequest {
  endTime?: number;
  limit?: number;
  regularHours?: boolean;
  // Past prices with the dividends paid since taken out, where the source has them.
  dividends?: boolean;
  background?: boolean;
  batch?: boolean;
  signal?: AbortSignal;
}

// The funding rate is in % per settlement, open interest in the base asset.
export type DerivativeKind = 'funding' | 'openInterest' | 'longShort';

export interface DerivativePoint {
  time: number;
  value: number;
}

export interface FundamentalPoint {
  time: number;
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  shares: number | null;
  equity: number | null;
}

export interface SourceChange {
  time: number;
  lines: string[];
}

// `ratio` is the shares each one became: 4 for a 4-for-1 split, 0.1 for a 1-for-10 reverse split.
export interface Split {
  date: string;
  ratio: number;
}

export interface MarketEvent {
  time: number;
  kind: 'earnings' | 'dividend' | 'split';
  lines: string[];
}

export interface NewsStory {
  id: number;
  t: number;
  headline: string;
  summary: string;
  source: string;
  url: string;
  symbols: string[];
}

export interface Footprint {
  // Prices are grouped into levels of this size: level i holds trades at prices nearest i * step.
  step: number;
  // By bar open time, then by level: volume bought at the ask and sold at the bid.
  bars: Map<number, Map<number, [buy: number, sell: number]>>;
  // The bar the oldest trade counted falls in: it and later bars have footprints, the first of them possibly partial.
  from: number;
  // When the oldest trade counted happened; -Infinity once the whole history is in.
  start: number;
  loading: boolean;
}

// A position the exchange closed out: `long` when a long was liquidated, which sells into the market.
export interface Liquidation {
  time: number;
  price: number;
  quantity: number;
  long: boolean;
}

export interface OrderBook {
  bids: Map<number, number>;
  asks: Map<number, number>;
  time: number;
  // Sizes outside these prices aren't known.
  low: number;
  high: number;
}

// Asks for every change to a book as it happens, and to hear when it stops being current.
export interface LiveBook {
  onLost(): void;
}

// The rate is a fraction per settlement.
export interface Funding {
  rate: number;
  next: number;
}

export interface LiveRequest extends Pick<CandleRequest, 'regularHours' | 'dividends'> {
  // More was missed than can be filled in: the bars have to be loaded again. Nothing more follows.
  onGap?(): void;
}

export interface DataFeed {
  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest): Promise<Candle[]>;
  supportsInterval?(symbol: string, interval: Interval): boolean;
  sessions?(symbol: string, from: number, to: number): Promise<TradingSession[] | null>;
  exchangeZone?(symbol: string): ExchangeZone;
  sourceChange?(symbol: string): Promise<SourceChange | null>;
  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: LiveRequest,
  ): () => void;
  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void): () => void;
  searchSymbols(query: string): Promise<SymbolInfo[]>;
  sourceNote?(symbol: string): string | null;
  onSourceChange?(listener: () => void): () => void;
}

// CompositeFeed asks a market's own source directly, so wrapping feeds (resampling, deferred) don't pass these on.
export interface MarketExtras {
  screen?(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void): (() => void) | null;
  footprint?(
    symbol: string,
    interval: Interval,
    since: number,
    onChange: (f: Footprint) => void,
    onState?: (s: ConnectionState) => void,
  ): (() => void) | null;
  liquidations?(symbol: string, onLiquidation: (l: Liquidation) => void): (() => void) | null;
  orderBook?(symbol: string, onBook: (book: OrderBook) => void, live?: LiveBook): (() => void) | null;
  funding?(symbol: string, onFunding: (f: Funding) => void): (() => void) | null;
  fetchNews?(symbol: string): Promise<NewsStory[]>;
  fetchEvents?(symbol: string): Promise<MarketEvent[]>;
  fetchSplits?(symbols: string[]): Promise<Record<string, Split[]>>;
  searchMarket?(market: Market, query: string): Promise<SymbolInfo[]>;
  stockTokens?(): Promise<string[]>;
  fetchFundamentalSummaries?(symbols: string[]): Promise<Record<string, FundamentalSummary>>;
  fetchFundamentals?(symbol: string): Promise<FundamentalPoint[]>;
  fetchDerivatives?(
    symbol: string,
    kind: DerivativeKind,
    interval: Interval,
    from: number,
    to: number,
  ): Promise<DerivativePoint[]>;
}

export type AppFeed = DataFeed & Required<MarketExtras>;
