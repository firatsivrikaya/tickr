import { isPerpetual, tickerOf } from './symbols.ts';

const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY'];

export function okxInstrument(symbol: string): string | null {
  const ticker = tickerOf(symbol);
  if (isPerpetual(ticker)) {
    return null;
  }
  const quote = QUOTES.find((q) => ticker.endsWith(q) && ticker.length > q.length);
  return quote ? `${ticker.slice(0, -quote.length)}-${quote}` : null;
}
