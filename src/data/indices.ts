import { INDEX_EXCHANGE, parseSymbol, symbolId, type SymbolInfo } from './symbols.ts';
import type { ExchangeZone } from './types.ts';

// Stock indices tickr charts without an index data licence, so none of them is the official index value. Most follow
// a perpetual contract that tracks its index around the clock; the rest scale an ETF by the fraction of the index
// one share is designed to hold.
export interface IndexInfo {
  ticker: string;
  alias: string;
  name: string;
  etf?: { symbol: string; scale: number };
}

export const INDICES: readonly IndexInfo[] = [
  { ticker: 'NDX', alias: 'US100', name: 'Nasdaq 100' },
  { ticker: 'SPX', alias: 'US500', name: 'S&P 500' },
  { ticker: 'DJI', alias: 'US30', name: 'Dow Jones Industrial Average', etf: { symbol: 'ARCA:DIA', scale: 100 } },
  { ticker: 'RUT', alias: 'US2000', name: 'Russell 2000', etf: { symbol: 'ARCA:IWM', scale: 10 } },
  { ticker: 'N225', alias: 'JP225', name: 'Nikkei 225' },
];

export function indexInfo(id: string) {
  const { ticker, market } = parseSymbol(id);
  return market === 'index' ? INDICES.find((i) => i.ticker === ticker) : undefined;
}

export const indexEtf = (id: string) => indexInfo(id)?.etf ?? null;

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
    name: `${i.name} · ${etf ?? 'live perp'}`,
    note: i.etf ? 'ETF-based' : 'Perp proxy',
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Matches the start of the ticker, the alias, the whole name or any word in it, ignoring punctuation and spaces, so
// "s&p", "sp500", "us100" and "nasdaq" all find what people mean.
export function searchIndices(query: string): SymbolInfo[] {
  const q = plain(query);
  if (!q) return [];
  const keys = (i: IndexInfo) => [i.ticker, i.alias, i.name, ...i.name.split(' ')].map(plain);
  return INDICES.filter((i) => keys(i).some((k) => k.startsWith(q))).map(indexSymbol);
}
