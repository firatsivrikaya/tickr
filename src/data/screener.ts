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
  volumeUsd: number;
  range: number;
  gap?: number;
  relVolume?: number;
  name?: string;
  sector?: string;
  lists?: string[];
  tradfi?: boolean;
}

export interface ScreenerInfo {
  asOf: number;
  delayedMinutes: number;
  timeZone: string;
}

export type ScreenerListener = (rows: ScreenerRow[], changed: Set<string> | null, info?: ScreenerInfo) => void;

export function rangePosition(price: number, low: number, high: number) {
  if (!(high > low)) {
    return NaN;
  }
  return Math.min(1, Math.max(0, (price - low) / (high - low)));
}

export function splitPair(pair: string, quotes: readonly string[]) {
  let quote = '';
  for (const q of quotes) {
    if (q.length > quote.length && pair.length > q.length && pair.endsWith(q)) {
      quote = q;
    }
  }
  return { base: quote ? pair.slice(0, -quote.length) : pair, quote };
}
