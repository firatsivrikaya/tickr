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
  // Latest regular close and latest trade time, to tell an extended-hours price from the regular one.
  rc?: number;
  t?: number;
  x?: 'pre' | 'post' | 'overnight';
  // Shares traded on every exchange in the latest session, 15 minutes late on the free plan.
  v?: number;
  // Set when the price is the full market 15 minutes late rather than IEX live.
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
  '1d': '1Day',
  '1w': '1Week',
  '1M': '1Month',
};

export const TICKER_PATTERN = /^[A-Z][A-Z0-9.\-]{0,9}$/;

// A stock's dividends and splits: ex-dates as YYYY-MM-DD, the cash per share, and a split's shares before and after.
export interface WireDividend {
  d: string;
  a: number;
  pay?: string;
  special?: boolean;
}

export interface WireActions {
  dividends: WireDividend[];
  splits: { d: string; from: number; to: number }[];
}

export interface WireNews {
  id: number;
  t: number;
  headline: string;
  summary: string;
  source: string;
  url: string;
  symbols: string[];
}
