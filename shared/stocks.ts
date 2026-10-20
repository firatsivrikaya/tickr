export interface WireBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface WireTrade {
  s: string;
  p: number;
  v: number;
  t: number;
}

export interface WireQuote {
  s: string;
  p: number;
  pc: number;
  // Close of the latest regular session and the time of the latest trade, so clients can tell an extended-hours
  // price from the regular one.
  rc?: number;
  t?: number;
  // Set when the latest trade was pre-market, after hours or overnight (8 pm to 4 am New York time).
  x?: 'pre' | 'post' | 'overnight';
  // Set when the price comes from the full market 15 minutes late rather than IEX live.
  dl?: 1;
}

// One trading day in New York local time: date, then pre-market start, regular open, regular close and
// after-hours end as HH:MM.
export interface WireSession {
  d: string;
  pre: string;
  o: string;
  c: string;
  post: string;
}

export type ScreenerList = 'active' | 'gainers' | 'losers';

// A screener row: symbol, exchange, company name, last price, previous close, day high and low, dollar volume, and
// which of Alpaca's lists (most active, top gainers, top losers) it came from.
export interface WireScreenerRow {
  s: string;
  x: string;
  n: string;
  p: number;
  pc: number;
  h: number;
  l: number;
  dv: number;
  lists: ScreenerList[];
}

export interface WireScreener {
  // Time of the newest trade in the data; far behind the clock means the market is closed.
  asOf: number;
  delayedMinutes: number;
  rows: WireScreenerRow[];
}

export interface WireAsset {
  s: string;
  n: string;
  x: string;
}

export interface StockStatus {
  configured: boolean;
  feed?: 'iex' | 'sip';
  streamLimit?: number;
  error?: string;
}

export const TIMEFRAMES: Record<string, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '4h': '4Hour',
  '1d': '1Day',
  '1w': '1Week',
  '1M': '1Month',
};

export const TICKER_PATTERN = /^[A-Z][A-Z0-9.\-]{0,9}$/;

// A stock's dividends and splits: ex-dates as YYYY-MM-DD, the cash per share, and a split's shares before and after.
export interface WireActions {
  dividends: { d: string; a: number; pay?: string; special?: boolean }[];
  splits: { d: string; from: number; to: number }[];
}

// A news story about a symbol: when, from whom, the headline and its summary, and where to read it.
export interface WireNews {
  id: number;
  t: number;
  headline: string;
  summary: string;
  source: string;
  url: string;
  symbols: string[];
}
