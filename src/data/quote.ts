import { SCREENER_QUOTES } from './binanceScreener.ts';
import { splitPair } from './screener.ts';
import { pairOf, parseSymbol } from './symbols.ts';

const DOLLARS = new Set(['USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'USD1', 'DAI', 'USD']);

// The currency a crypto pair is priced in when that isn't dollars, such as TRY for BTCTRY or BTC for ETHBTC. Null for
// everything else. The portfolio and the practice account count in dollars, so they can't hold these at face value.
export function foreignQuote(symbol: string) {
  const { market, ticker } = parseSymbol(symbol);
  if (market !== 'crypto') {
    return null;
  }
  const { quote } = splitPair(pairOf(ticker), SCREENER_QUOTES);
  return DOLLARS.has(quote) ? null : quote || 'another currency';
}
