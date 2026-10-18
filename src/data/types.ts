import type { SymbolInfo } from './symbols';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'] as const;
export type Interval = (typeof INTERVALS)[number];

const MIN = 60_000;
export const INTERVAL_MS: Record<Interval, number> = {
  '1m': MIN,
  '5m': 5 * MIN,
  '15m': 15 * MIN,
  '30m': 30 * MIN,
  '1h': 60 * MIN,
  '4h': 240 * MIN,
  '1d': 1440 * MIN,
  '1w': 7 * 1440 * MIN,
  '1M': 30 * 1440 * MIN, // nominal; only used for spacing/extrapolation
};

export interface Ticker {
  symbol: string;
  price: number;
  change: number;
  changePct: number;
}

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface DataFeed {
  fetchCandles(symbol: string, interval: Interval, opts?: { endTime?: number; limit?: number }): Promise<Candle[]>;
  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ): () => void;
  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void): () => void;
  searchSymbols(query: string): Promise<SymbolInfo[]>;
}
