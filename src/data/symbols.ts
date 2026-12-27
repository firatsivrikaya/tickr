import type { WireQuote } from '../../shared/stocks.ts';
import type { Ticker } from './types.ts';

export type Market = 'crypto' | 'us' | 'index' | 'spread';

export interface SymbolInfo {
  id: string;
  ticker: string;
  exchange: string;
  market: Market;
  name?: string;
  alias?: string;
  note?: string;
}

export const CRYPTO_EXCHANGE = 'BINANCE';
export const INDEX_EXCHANGE = 'INDEX';
export const SPREAD_EXCHANGE = 'SPREAD';

export function parseSymbol(id: string) {
  const at = id.indexOf(':');
  const exchange = at < 0 ? CRYPTO_EXCHANGE : id.slice(0, at);
  if (exchange === SPREAD_EXCHANGE) {
    return { exchange, ticker: id.slice(at + 1).replace(/[A-Z_]+:/g, ''), market: 'spread' as Market };
  }
  const ticker = at < 0 ? id : id.slice(at + 1);
  const market: Market = exchange === CRYPTO_EXCHANGE ? 'crypto' : exchange === INDEX_EXCHANGE ? 'index' : 'us';
  return { exchange, ticker, market };
}

export const symbolId = (exchange: string, ticker: string) => `${exchange}:${ticker}`;

const PERP_SUFFIX = '.P';
export const isPerpetual = (ticker: string) => ticker.endsWith(PERP_SUFFIX);
export const perpetualTicker = (pair: string) => pair + PERP_SUFFIX;
export const pairOf = (ticker: string) => (isPerpetual(ticker) ? ticker.slice(0, -PERP_SUFFIX.length) : ticker);

export const tickerOf = (id: string) => parseSymbol(id).ticker;

// Alpaca's news covers stocks by ticker and crypto by its US-dollar pair (BTCUSDT's is BTCUSD).
export function newsTicker(id: string) {
  const { market, ticker } = parseSymbol(id);
  const base = market === 'crypto' ? /^(.+?)(USDT|USDC|FDUSD|USD)$/.exec(pairOf(ticker))?.[1] : undefined;
  return market === 'us' ? ticker : base ? `${base}USD` : null;
}

export const qualify = (id: string) => (id.includes(':') ? id : symbolId(CRYPTO_EXCHANGE, id));

export const quoteTicker = (symbol: string, q: WireQuote): Ticker => ({
  symbol,
  price: q.p,
  change: q.p - q.pc,
  changePct: q.pc ? ((q.p - q.pc) / q.pc) * 100 : 0,
});
