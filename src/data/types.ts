import type { FundamentalSummary } from '../../shared/fundamentals.ts';
import type { Interval } from './intervals.ts';
import type { ScreenerListener, ScreenerMarket } from './screener.ts';
import type { SymbolInfo } from './symbols.ts';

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

// The bought volume of two bars together, known only when both are.
export const addBuyVolume = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? undefined : a + b);

export interface Ticker {
  symbol: string;
  price: number;
  change: number;
  changePct: number;
  // Markets with sessions: the latest regular-session close and when the latest trade happened.
  regularClose?: number;
  time?: number;
  extended?: 'pre' | 'post' | 'overnight';
  // The price is 15 minutes old: the full market's, where the live feed had no trade.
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

// 'busy': a background request the source declined so it could keep its limits for charts being opened.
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
  // Only regular trading hours, for markets that have them; intraday bars then start at each session's open.
  regularHours?: boolean;
  // A prefetch nobody is waiting for yet, which a rate-limited source may decline.
  background?: boolean;
  // One of many requested at once, which a source may answer together.
  batch?: boolean;
  // Aborted once nobody wants the bars any more, such as a chart switched to another symbol: a source stops what it
  // hasn't fetched yet.
  signal?: AbortSignal;
}

// Futures-market figures for a symbol whose market has a perpetual: the funding rate in % per settlement, open
// interest in the base asset, and the ratio of long to short accounts.
export type DerivativeKind = 'funding' | 'openInterest' | 'longShort';

export interface DerivativePoint {
  time: number;
  value: number;
}

// A company's figures as its filings stood from `time` on: trailing twelve months, and the latest shares and equity.
export interface FundamentalPoint {
  time: number;
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  shares: number | null;
  equity: number | null;
}

// Where a symbol's bars change to another source, whose prices can differ. Described on hover or tap, as a marker is.
export interface SourceChange {
  time: number;
  lines: string[];
}

// `ratio` is the shares each one became: 4 for a 4-for-1 split, 0.1 for a 1-for-10 reverse split.
export interface Split {
  date: string;
  ratio: number;
}

// Earnings, dividends and splits, marked along the bottom of a chart; `lines` describe it on hover.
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

// Volume traded at each price in each bar, split by the side that took liquidity. Updated in place as trades arrive.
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

// One trade as it happens: `buy` when the taker bought, lifting the ask.
export interface LiveTrade {
  time: number;
  price: number;
  quantity: number;
  buy: boolean;
}

// An order book in sync with the exchange: size resting at each price, and when it was read.
export interface OrderBook {
  bids: Map<number, number>;
  asks: Map<number, number>;
  time: number;
}

// A perpetual's funding rate as it stands now, a fraction per settlement, and when the next settlement is.
export interface Funding {
  rate: number;
  next: number;
}

export interface DataFeed {
  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest): Promise<Candle[]>;
  supportsInterval?(symbol: string, interval: Interval): boolean;
  // Trading days overlapping [from, to], or null for a market that never closes.
  sessions?(symbol: string, from: number, to: number): Promise<TradingSession[] | null>;
  exchangeZone?(symbol: string): ExchangeZone;
  sourceChange?(symbol: string): Promise<SourceChange | null>;
  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ): () => void;
  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void): () => void;
  searchSymbols(query: string): Promise<SymbolInfo[]>;
  // Where a symbol's prices come from while its usual source is unreachable ("via OKX"), or null.
  sourceNote?(symbol: string): string | null;
  onSourceChange?(listener: () => void): () => void;
}

// What a market's own source has beyond candles and prices. CompositeFeed asks the source directly, so feeds that wrap
// one (resampling, deferred) don't pass these along.
export interface MarketExtras {
  // Every symbol in a market, kept up to date for the screener; null when the source has no screener for it.
  screen?(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void): (() => void) | null;
  // Trades summed into a footprint per bar, from about `since` (as far back as the source allows) and then live; null
  // when the source has no trades for the symbol.
  footprint?(
    symbol: string,
    interval: Interval,
    since: number,
    onChange: (f: Footprint) => void,
    onState?: (s: ConnectionState) => void,
  ): (() => void) | null;
  // Liquidations as they happen, from now on; null when the symbol has none to report.
  liquidations?(symbol: string, onLiquidation: (l: Liquidation) => void): (() => void) | null;
  // Every trade as it happens, from now on; null where the source has no trade stream.
  trades?(symbol: string, onTrade: (t: LiveTrade) => void): (() => void) | null;
  // The live order book, handed out every `sampleMs` (once a second unless asked); null where the source has none.
  orderBook?(symbol: string, onBook: (book: OrderBook) => void, sampleMs?: number): (() => void) | null;
  // The live funding rate of a perpetual; null for anything else.
  funding?(symbol: string, onFunding: (f: Funding) => void): (() => void) | null;
  // The latest news about a symbol, newest first.
  fetchNews?(symbol: string): Promise<NewsStory[]>;
  // The company events a symbol has had, oldest first; empty for markets without them.
  fetchEvents?(symbol: string): Promise<MarketEvent[]>;
  // By symbol, for those that could be looked up.
  fetchSplits?(symbols: string[]): Promise<Record<string, Split[]>>;
  // Base assets that are stocks in token form, for telling them from coins.
  stockTokens?(): Promise<string[]>;
  // By symbol, for the companies that file figures; funds and other markets are left out.
  fetchFundamentalSummaries?(symbols: string[]): Promise<Record<string, FundamentalSummary>>;
  // A company's filings, oldest first; empty for anything that files none.
  fetchFundamentals?(symbol: string): Promise<FundamentalPoint[]>;
  // Points in [from, to], oldest first; empty when the symbol has no such data.
  fetchDerivatives?(
    symbol: string,
    kind: DerivativeKind,
    interval: Interval,
    from: number,
    to: number,
  ): Promise<DerivativePoint[]>;
}

// The app's feed: every market, with each extra answered (null or empty where a market has none).
export type AppFeed = DataFeed & Required<MarketExtras>;
