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
  rc?: number;
  t?: number;
  x?: 'pre' | 'post' | 'overnight';
  v?: number;
  dl?: 1;
}

export interface WireSession {
  d: string;
  pre: string;
  o: string;
  c: string;
  post: string;
}

export type ScreenerList = 'active' | 'gainers' | 'losers' | 'gaps' | 'volume';

export interface WireScreenerRow {
  s: string;
  x: string;
  n: string;
  p: number;
  pc: number;
  h: number;
  l: number;
  dv: number;
  // How far from the last close the day opened, in percent, and how many usual days' volume it has had.
  gap: number;
  rv: number;
  lists: ScreenerList[];
}

export interface WireScreener {
  asOf: number;
  delayedMinutes: number;
  rows: WireScreenerRow[];
}

export interface WireSectorRow {
  s: string;
  x: string;
  n: string;
  sector: string;
  // In proportion to what the company is worth on the market.
  size: number;
  p: number;
  ch: number | null;
}

export interface WireSector {
  asOf: number;
  delayedMinutes: number;
  rows: WireSectorRow[];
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

/** The newest stories on some symbols, and whether there are older ones. */
export interface WireNewsPage {
  stories: WireNews[];
  more: boolean;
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
