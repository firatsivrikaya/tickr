export type Market = 'crypto' | 'us' | 'index';

export interface SymbolInfo {
  id: string;
  ticker: string;
  exchange: string;
  market: Market;
  name?: string;
  alias?: string;
  // A short qualifier for symbols that stand in for something else, such as "Perp proxy" or "ETF-based".
  note?: string;
}

export const CRYPTO_EXCHANGE = 'BINANCE';
export const INDEX_EXCHANGE = 'INDEX';

export function parseSymbol(id: string) {
  const at = id.indexOf(':');
  const exchange = at < 0 ? CRYPTO_EXCHANGE : id.slice(0, at);
  const ticker = at < 0 ? id : id.slice(at + 1);
  const market: Market = exchange === CRYPTO_EXCHANGE ? 'crypto' : exchange === INDEX_EXCHANGE ? 'index' : 'us';
  return { exchange, ticker, market };
}

export const symbolId = (exchange: string, ticker: string) => `${exchange}:${ticker}`;

export const tickerOf = (id: string) => parseSymbol(id).ticker;

export const qualify = (id: string) => (id.includes(':') ? id : symbolId(CRYPTO_EXCHANGE, id));
