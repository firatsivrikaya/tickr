import type { ConnectionState } from './types.ts';

// What a screener lists: crypto spot pairs, crypto perpetuals or US stocks.
export type ScreenerMarket = 'crypto' | 'perps' | 'us';

export interface ScreenerRow {
  id: string;
  ticker: string;
  base: string;
  quote: string;
  price: number;
  change: number;
  changePct: number;
  high: number;
  low: number;
  quoteVolume: number;
  // 24h volume converted to US dollars, so one threshold works across quote currencies; NaN when unknown.
  volumeUsd: number;
  // Where the last price sits in the 24h range: 0 at the low, 1 at the high, NaN when the range is flat.
  range: number;
  name?: string;
  // Lists the source ranks the symbol in, such as 'active', 'gainers' or 'losers'.
  lists?: string[];
  // A perpetual on a stock, commodity or index rather than a coin.
  tradfi?: boolean;
}

export interface ScreenerInfo {
  // Time of the newest trade behind the rows, and how far the source runs behind real time.
  asOf: number;
  delayedMinutes: number;
  // The market's own time zone, for saying which trading day the data is from.
  timeZone: string;
}

// `changed` lists the ids updated since the last call; null means a full snapshot.
export type ScreenerListener = (rows: ScreenerRow[], changed: Set<string> | null, info?: ScreenerInfo) => void;

export type ScreenerStart = (onRows: ScreenerListener, onState?: (s: ConnectionState) => void) => () => void;

// Starts a screener whose code is loaded on first use; stopping it before then cancels the start.
export function startLoaded(load: () => Promise<ScreenerStart>, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
  let stop: (() => void) | null = null;
  let stopped = false;
  onState?.('connecting');
  load().then(
    (start) => {
      if (!stopped) {
        stop = start(onRows, onState);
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

export function rangePosition(price: number, low: number, high: number) {
  if (!(high > low)) {
    return NaN;
  }
  return Math.min(1, Math.max(0, (price - low) / (high - low)));
}

// Picks the longest known quote currency the pair ends with, keeping a non-empty base.
export function splitPair(pair: string, quotes: readonly string[]) {
  let quote = '';
  for (const q of quotes) {
    if (q.length > quote.length && pair.length > q.length && pair.endsWith(q)) {
      quote = q;
    }
  }
  return { base: quote ? pair.slice(0, -quote.length) : pair, quote };
}
