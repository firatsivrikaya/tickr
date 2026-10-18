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
