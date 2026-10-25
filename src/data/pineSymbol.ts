import { INDICES } from './indices.ts';
import { parseFormula, spreadId } from './spreadFormula.ts';
import { CRYPTO_EXCHANGE, INDEX_EXCHANGE, symbolId } from './symbols.ts';

// Exchanges scripts name for markets tickr charts as indices, commodities, rates, currencies or crypto market data.
const INDEX_PREFIXES = new Set([
  'TVC', 'SP', 'SPCFD', 'CBOE', 'DJ', 'CRYPTOCAP', 'FX', 'FX_IDC', 'OANDA', 'FOREXCOM', 'PEPPERSTONE', 'CAPITALCOM',
  'ICEUS', 'ICEEUR', 'NYMEX', 'COMEX', 'CME', 'CME_MINI', 'CBOT', 'FRED', 'ECONOMICS', 'INDEX', 'BIST',
]);
// Other crypto exchanges' pairs are read from Binance, quoted in USDT where they're quoted in dollars.
const CRYPTO_PREFIXES = new Set(['BINANCE', 'BINANCEUS', 'COINBASE', 'BYBIT', 'OKX', 'KRAKEN', 'BITSTAMP', 'BITFINEX', 'KUCOIN']);
const US_PREFIXES = new Set(['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'NYSEARCA', 'BATS', 'OTC']);
const QUOTES = /(USDT|USDC|FDUSD|BUSD|TUSD|BTC|ETH|BNB)(\.P)?$/;

// Korea's indices by TradingView's names. KOSPI is the composite, which tickr has no data for: reading it as KOSPI
// 200 would give a script another index's prices, and reading it as a US ticker would give it nothing real.
const KOREA: Record<string, string | null> = { KOSPI200: 'KS200', KOSPI: null };

const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

function indexOf(ticker: string, broad: boolean) {
  const t = plain(ticker);
  const info =
    INDICES.find((i) => plain(i.ticker) === t || plain(i.alias) === t) ??
    (broad ? INDICES.find((i) => i.keywords?.some((k) => plain(k) === t)) : undefined);
  return info ? symbolId(INDEX_EXCHANGE, info.ticker) : null;
}

// The tickr symbol for one a Pine script names ("AMEX:SPY", "BINANCE:BTCUSDT", "TVC:US10Y", "CRYPTOCAP:BTC.D"), or
// a formula over them ("BINANCE:BTCUSDT/BINANCE:ETHUSDT"), or null for one tickr has no data for.
export function resolvePineSymbol(name: string): string | null {
  if (/[/*+()-]/.test(name.replace(/^-/, ''))) {
    const formula = parseFormula(name);
    const legs = formula?.legs.map(resolveOne);
    return formula && legs?.every((l) => l !== null) ? spreadId({ ...formula, legs: legs as string[] }) : null;
  }
  return resolveOne(name);
}

function resolveOne(name: string): string | null {
  const text = name.trim().toUpperCase();
  const at = text.indexOf(':');
  const prefix = at < 0 ? '' : text.slice(0, at);
  const ticker = at < 0 ? text : text.slice(at + 1);
  if (!ticker || /[\s/*+()-]/.test(ticker)) {
    return null;
  }
  if (Object.hasOwn(KOREA, ticker) && (!prefix || prefix === 'KRX' || INDEX_PREFIXES.has(prefix))) {
    const index = KOREA[ticker];
    return index ? symbolId(INDEX_EXCHANGE, index) : null;
  }
  if (CRYPTO_PREFIXES.has(prefix)) {
    return symbolId(CRYPTO_EXCHANGE, QUOTES.test(ticker) ? ticker : ticker.replace(/USD(\.P)?$/, 'USDT$1'));
  }
  if (INDEX_PREFIXES.has(prefix)) {
    return indexOf(ticker, true);
  }
  if (US_PREFIXES.has(prefix)) {
    // NASDAQ:NDX and the like are the indices themselves; NYSE:GOLD is Barrick, not gold.
    const index = INDICES.find((i) => i.kind === 'index' && i.ticker === ticker);
    return index ? symbolId(INDEX_EXCHANGE, index.ticker) : symbolId(prefix === 'NYSEARCA' ? 'ARCA' : prefix, ticker);
  }
  if (prefix) {
    return null;
  }
  return indexOf(ticker, false) ?? (QUOTES.test(ticker) && ticker.length > 5 ? symbolId(CRYPTO_EXCHANGE, ticker) : symbolId('NASDAQ', ticker));
}
