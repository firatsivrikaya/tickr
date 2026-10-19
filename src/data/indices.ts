import { INDEX_EXCHANGE, parseSymbol, symbolId, type SymbolInfo } from './symbols.ts';
import type { ExchangeZone } from './types.ts';

// Stock indices tickr charts without an index data licence, so none of them is the official index value. Most follow
// a perpetual contract that tracks its index around the clock; the rest scale an ETF by the fraction of the index
// one share is designed to hold.
export interface IndexInfo {
  ticker: string;
  alias: string;
  name: string;
  kind: 'index' | 'commodity' | 'rate';
  // Other words people search for it by.
  keywords?: string[];
  etf?: { symbol: string; scale: number };
  // A daily series from the Federal Reserve (FRED), for what has no free live feed.
  fred?: string;
}

export const INDICES: readonly IndexInfo[] = [
  { ticker: 'NDX', alias: 'US100', name: 'Nasdaq 100', kind: 'index' },
  { ticker: 'SPX', alias: 'US500', name: 'S&P 500', kind: 'index' },
  { ticker: 'DJI', alias: 'US30', name: 'Dow Jones Industrial Average', kind: 'index', etf: { symbol: 'ARCA:DIA', scale: 100 } },
  { ticker: 'RUT', alias: 'US2000', name: 'Russell 2000', kind: 'index', etf: { symbol: 'ARCA:IWM', scale: 10 } },
  { ticker: 'N225', alias: 'JP225', name: 'Nikkei 225', kind: 'index' },
  { ticker: 'BRENT', alias: 'BRENT', name: 'Brent crude oil', kind: 'commodity', keywords: ['ukoil', 'oil', 'petrol', 'crude'] },
  { ticker: 'WTI', alias: 'WTI', name: 'WTI crude oil', kind: 'commodity', keywords: ['usoil', 'oil', 'petrol', 'crude'] },
  { ticker: 'GOLD', alias: 'GOLD', name: 'Gold', kind: 'commodity', keywords: ['xauusd', 'xau', 'altin'] },
  { ticker: 'SILVER', alias: 'SILVER', name: 'Silver', kind: 'commodity', keywords: ['xagusd', 'xag', 'gumus'] },
  { ticker: 'NATGAS', alias: 'NATGAS', name: 'Natural gas', kind: 'commodity', keywords: ['gas', 'ngas'] },
  { ticker: 'COPPER', alias: 'COPPER', name: 'Copper', kind: 'commodity', keywords: ['bakir'] },
  {
    ticker: 'US10Y',
    alias: 'US10Y',
    name: 'US 10-year Treasury yield',
    kind: 'rate',
    fred: 'DGS10',
    keywords: ['tnx', 'treasury', 'bond', 'yield', 'rates', 'tahvil'],
  },
];

export function indexInfo(id: string) {
  const { ticker, market } = parseSymbol(id);
  return market === 'index' ? INDICES.find((i) => i.ticker === ticker) : undefined;
}

export const indexEtf = (id: string) => indexInfo(id)?.etf ?? null;

export const indexFred = (id: string) => indexInfo(id)?.fred ?? null;

// How each stand-in gets its numbers, said briefly next to its name.
export const indexNote = (i: IndexInfo) => (i.fred ? 'Daily, FRED' : i.etf ? 'ETF-based' : 'Perp proxy');

// The clock a symbol's days follow. Perps trade around the clock on UTC days; ETF-based indices follow New York.
export function marketZone(id: string): ExchangeZone {
  const { market } = parseSymbol(id);
  return market === 'us' || (market === 'index' && indexEtf(id)) ? 'new-york' : 'utc';
}

export function indexSymbol(i: IndexInfo): SymbolInfo {
  const etf = i.etf && `≈ ${parseSymbol(i.etf.symbol).ticker} × ${i.etf.scale}`;
  return {
    id: symbolId(INDEX_EXCHANGE, i.ticker),
    ticker: i.ticker,
    exchange: INDEX_EXCHANGE,
    market: 'index',
    alias: i.alias,
    name: `${i.name} · ${etf ?? (i.fred ? 'daily close, Federal Reserve' : 'live perp')}`,
    note: indexNote(i),
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Matches the start of the ticker, the alias, the whole name or any word in it, ignoring punctuation and spaces, so
// "s&p", "sp500", "us100" and "nasdaq" all find what people mean.
export function searchIndices(query: string): SymbolInfo[] {
  const q = plain(query);
  if (!q) return [];
  const keys = (i: IndexInfo) => [i.ticker, i.alias, i.name, ...i.name.split(' '), ...(i.keywords ?? [])].map(plain);
  return INDICES.filter((i) => keys(i).some((k) => k.startsWith(q))).map(indexSymbol);
}
