import { cotCode, cotTicker } from './cot.ts';
import { INDICES } from './indices.ts';
import { parseFormula, spreadId, type Node, type Spread } from './spreadFormula.ts';
import { CRYPTO_EXCHANGE, INDEX_EXCHANGE, symbolId } from './symbols.ts';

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

// TradingView's ECONOMICS series count single units of currency; FRED publishes the same series in millions or more.
const ECONOMICS: Record<string, [ticker: string, unit: number]> = {
  USCBBS: ['FEDASSETS', 1e6],
  EUCBBS: ['ECBASSETS', 1e6],
  JPCBBS: ['BOJASSETS', 1e8],
  USM2: ['USM2', 1e9],
};

interface Leg {
  id: string;
  unit?: number;
  inverse?: boolean;
}

const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

function indexOf(ticker: string, broad: boolean) {
  const t = plain(ticker);
  const info =
    INDICES.find((i) => plain(i.ticker) === t || plain(i.alias) === t) ??
    (broad ? INDICES.find((i) => i.keywords?.some((k) => plain(k) === t)) : undefined);
  return info ? symbolId(INDEX_EXCHANGE, info.ticker) : null;
}

export function resolvePineSymbol(name: string): string | null {
  const formula: Spread | null = /[/*+()-]/.test(name.replace(/^-/, '')) ? parseFormula(name) : { legs: [name], root: { k: 'leg', i: 0 } };
  const legs = formula?.legs.map(resolveLeg);
  if (!formula || !legs?.every((l) => l !== null)) {
    return null;
  }
  const plainLegs = legs as Leg[];
  if (formula.root.k === 'leg' && !plainLegs[0].unit && !plainLegs[0].inverse) {
    return plainLegs[0].id;
  }
  return spreadId({ legs: plainLegs.map((l) => l.id), root: inLegUnits(formula.root, plainLegs) });
}

function inLegUnits(node: Node, legs: Leg[]): Node {
  if (node.k === 'num') {
    return node;
  }
  if (node.k === 'neg') {
    return { k: 'neg', a: inLegUnits(node.a, legs) };
  }
  if (node.k === 'op') {
    return { ...node, a: inLegUnits(node.a, legs), b: inLegUnits(node.b, legs) };
  }
  const { unit, inverse } = legs[node.i];
  const value: Node = inverse ? { k: 'op', op: '/', a: { k: 'num', v: 1 }, b: node } : node;
  return unit ? { k: 'op', op: '*', a: value, b: { k: 'num', v: unit } } : value;
}

function resolveLeg(name: string): Leg | null {
  const text = name.trim().toUpperCase();
  const at = text.indexOf(':');
  const prefix = at < 0 ? '' : text.slice(0, at);
  const ticker = text.slice(at + 1);
  if (/^COT[23]?$/.test(prefix)) {
    const cot = cotTicker(text);
    return cotCode(cot) ? { id: symbolId(INDEX_EXCHANGE, cot) } : null;
  }
  if (prefix === 'ECONOMICS' && Object.hasOwn(ECONOMICS, ticker)) {
    const [index, unit] = ECONOMICS[ticker];
    return { id: symbolId(INDEX_EXCHANGE, index), unit };
  }
  const fred = prefix === 'FRED' ? INDICES.find((i) => i.fred === ticker) : undefined;
  const id = fred ? symbolId(INDEX_EXCHANGE, fred.ticker) : resolveOne(name);
  if (id) {
    return { id };
  }
  // TradingView quotes every currency pair both ways; tickr charts each one way round.
  const pair = /^([A-Z]{3})([A-Z]{3})$/.exec(ticker);
  const flipped = pair && INDICES.find((i) => i.kind === 'forex' && i.ticker === pair[2] + pair[1]);
  return flipped && (!prefix || INDEX_PREFIXES.has(prefix)) ? { id: symbolId(INDEX_EXCHANGE, flipped.ticker), inverse: true } : null;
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
