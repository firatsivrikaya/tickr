import { cotCode } from './cot.ts';
import { INDEX_EXCHANGE, parseSymbol, symbolId, type SymbolInfo } from './symbols.ts';
import type { ExchangeZone } from './types.ts';
import { spreadOf } from './spreadFormula.ts';
import { BRENT_HOURS, EQUITY_FUTURES_HOURS, FOREX_HOURS, FUTURES_HOURS, tradingDay, type MarketHours } from './marketSessions.ts';
import { newYorkDay, utcDay } from './sessions.ts';

export interface IndexInfo {
  ticker: string;
  alias: string;
  name: string;
  kind: 'index' | 'fund' | 'commodity' | 'forex' | 'rate' | 'crypto' | 'economy';
  keywords?: string[];
  perp?: string;
  etf?: { symbol: string; scale: number };
  fred?: string;
  // The CFTC's code for the futures contract this market follows, for its Commitments of Traders reports.
  cftc?: string;
  monthly?: boolean;
}

const perp = (
  kind: IndexInfo['kind'],
  ticker: string,
  name: string,
  coin: string,
  keywords?: string[],
  alias = ticker,
): IndexInfo => ({ ticker, alias, name, kind, perp: coin, ...(keywords ? { keywords } : {}) });

const RATE_WORDS = ['treasury', 'bond', 'yield', 'rates', 'tahvil'];

const rate = (years: number, ticker: string, coin: string, fred: string, keywords: string[] = []): IndexInfo => ({
  ...perp('rate', ticker, `US ${years}-year Treasury yield`, coin, [...keywords, ...RATE_WORDS]),
  fred,
});

const economy = (ticker: string, name: string, fred: string, keywords: string[], monthly = false): IndexInfo => ({
  ticker,
  alias: ticker,
  name,
  kind: 'economy',
  fred,
  keywords: [...keywords, 'economy', 'macro'],
  ...(monthly ? { monthly } : {}),
});

export const INDICES: readonly IndexInfo[] = [
  { ...perp('index', 'NDX', 'Nasdaq 100', 'xyz:XYZ100', undefined, 'US100'), fred: 'NASDAQ100', cftc: '209742' },
  { ...perp('index', 'SPX', 'S&P 500', 'xyz:SP500', ['spx500'], 'US500'), fred: 'SP500', cftc: '13874A' },
  {
    ticker: 'XU100',
    alias: 'BIST100',
    name: 'BIST 100',
    kind: 'index',
    fred: 'bist:XU100',
    keywords: ['bist', 'borsa', 'istanbul', 'turkey', 'turkiye', 'xu100'],
  },
  {
    ticker: 'XU100USD',
    alias: 'BIST100USD',
    name: 'BIST 100 in dollars',
    kind: 'index',
    fred: 'bist:XU100USD',
    keywords: ['bist', 'borsa', 'istanbul', 'turkey', 'turkiye', 'dolar', 'dollar'],
  },
  {
    ticker: 'ZPX30',
    alias: 'ZPX30',
    name: 'Ziraat Portföy BIST 30 ETF',
    kind: 'fund',
    fred: 'bistfund:ZPX30',
    keywords: ['bist', 'bist30', 'borsa', 'istanbul', 'turkey', 'turkiye', 'ziraat', 'etf', 'fon'],
  },
  { ticker: 'DJI', alias: 'US30', name: 'Dow Jones Industrial Average', kind: 'index', etf: { symbol: 'ARCA:DIA', scale: 100 }, cftc: '124603' },
  { ticker: 'RUT', alias: 'US2000', name: 'Russell 2000', kind: 'index', etf: { symbol: 'ARCA:IWM', scale: 10 }, cftc: '239742' },
  { ...perp('index', 'N225', 'Nikkei 225', 'xyz:JP225', undefined, 'JP225'), fred: 'NIKKEI225', cftc: '240741' },
  perp('index', 'KS200', 'KOSPI 200', 'xyz:KR200', ['kospi', 'korea'], 'KR200'),
  { ticker: 'VIX', alias: 'VIX', name: 'Cboe Volatility Index', kind: 'index', fred: 'cboe:VIX', cftc: '1170E1', keywords: ['volatility', 'fear'] },
  {
    ticker: 'DXY',
    alias: 'DXY',
    name: 'US Dollar Index',
    kind: 'forex',
    fred: 'ecb:DXY',
    cftc: '098662',
    keywords: ['dollar', 'dolar', 'usdx'],
  },
  { ...perp('commodity', 'BRENT', 'Brent crude oil', 'xyz:BRENTOIL', ['ukoil', 'oil', 'petrol', 'crude']), fred: 'DCOILBRENTEU' },
  { ...perp('commodity', 'WTI', 'WTI crude oil', 'xyz:CL', ['usoil', 'oil', 'petrol', 'crude']), fred: 'DCOILWTICO', cftc: '067651' },
  { ...perp('commodity', 'HEATOIL', 'Heating oil', 'xyz:HO', ['diesel', 'ulsd']), fred: 'DHOILNYH', cftc: '022651' },
  { ...perp('commodity', 'NATGAS', 'Natural gas', 'xyz:NATGAS', ['gas', 'ngas']), fred: 'DHHNGSP', cftc: '023651' },
  { ...perp('commodity', 'GOLD', 'Gold', 'xyz:GOLD', ['xauusd', 'xau', 'altin']), fred: 'ounce:GOLD', cftc: '088691' },
  { ...perp('commodity', 'SILVER', 'Silver', 'xyz:SILVER', ['xagusd', 'xag', 'gumus']), fred: 'ounce:SILVER', cftc: '084691' },
  { ...perp('commodity', 'PLATINUM', 'Platinum', 'xyz:PLATINUM', ['xptusd', 'xpt', 'platin']), cftc: '076651' },
  { ...perp('commodity', 'PALLADIUM', 'Palladium', 'xyz:PALLADIUM', ['xpdusd', 'xpd']), cftc: '075651' },
  { ...perp('commodity', 'COPPER', 'Copper', 'xyz:COPPER', ['bakir']), cftc: '085692' },
  { ...perp('forex', 'EURUSD', 'Euro / US dollar', 'xyz:EUR', ['eur', 'euro', 'fx', 'forex']), fred: 'DEXUSEU', cftc: '099741' },
  { ...perp('forex', 'GBPUSD', 'British pound / US dollar', 'xyz:GBP', ['gbp', 'cable', 'sterling', 'fx', 'forex']), fred: 'DEXUSUK', cftc: '096742' },
  { ...perp('forex', 'USDJPY', 'US dollar / Japanese yen', 'xyz:JPY', ['jpy', 'yen', 'fx', 'forex']), fred: 'DEXJPUS' },
  {
    ticker: 'USDKRW',
    alias: 'USDKRW',
    name: 'US dollar / South Korean won',
    kind: 'forex',
    fred: 'ecb:USDKRW',
    keywords: ['krw', 'won', 'korea', 'fx', 'forex'],
  },
  rate(2, 'US02Y', 'para:2Y', 'DGS2'),
  rate(10, 'US10Y', 'para:10Y', 'DGS10', ['tnx']),
  rate(30, 'US30Y', 'para:30Y', 'DGS30'),
  perp('crypto', 'TOTAL2', 'Crypto market cap excluding Bitcoin, $B', 'para:TOTAL2', ['altcoin', 'marketcap']),
  perp('crypto', 'BTCD', 'Bitcoin dominance, %', 'para:BTCD', ['dominance'], 'BTC.D'),
  perp('crypto', 'OTHERS', 'Crypto market cap outside the top 10, $B', 'para:OTHERS', ['altcoin', 'marketcap']),
  economy('USCPI', 'US consumer price index (CPI-U)', 'CPIAUCSL', ['cpi', 'inflation', 'enflasyon'], true),
  economy('USUR', 'US unemployment rate, %', 'UNRATE', ['unemployment', 'jobs', 'issizlik'], true),
  economy('FEDFUNDS', 'Effective federal funds rate, %', 'DFF', ['fed', 'interest', 'faiz']),
  economy('USM2', 'US M2 money supply, $B', 'M2SL', ['m2', 'money', 'liquidity'], true),
  economy('FEDASSETS', 'Federal Reserve total assets, $M', 'WALCL', ['fed', 'balance sheet', 'walcl', 'liquidity']),
  economy('USTGA', 'US Treasury General Account, $M', 'WTREGEN', ['tga', 'treasury', 'liquidity']),
  economy('USRRP', 'Fed overnight reverse repos, $B', 'RRPONTSYD', ['rrp', 'repo', 'liquidity']),
  economy('ECBASSETS', 'ECB total assets, €M', 'ECBASSETSW', ['ecb', 'balance sheet', 'liquidity']),
  economy('BOJASSETS', 'Bank of Japan total assets, ¥100M', 'JPNASSETS', ['boj', 'balance sheet', 'liquidity'], true),
  economy('T10Y2Y', 'US 10-year minus 2-year Treasury spread, %', 'T10Y2Y', ['spread', 'curve', 'inversion']),
  economy('USDBROAD', 'US dollar index, broad trade-weighted', 'DTWEXBGS', ['dollar', 'dolar']),
];

export function indexInfo(id: string) {
  const { ticker, market } = parseSymbol(id);
  return market === 'index' ? INDICES.find((i) => i.ticker === ticker) : undefined;
}

export const indexEtf = (id: string) => indexInfo(id)?.etf ?? null;

export const indexFred = (id: string) => {
  const { ticker, market } = parseSymbol(id);
  return indexInfo(id)?.fred ?? (market === 'index' && cotCode(ticker) ? `cot:${ticker}` : null);
};

export const cftcCode = (id: string) => indexInfo(id)?.cftc ?? cotCode(parseSymbol(id).ticker);

export const indexPerp = (id: string) => indexInfo(id)?.perp ?? null;

export const indexMonthly = (id: string) => !!indexInfo(id)?.monthly;

// The hours of the market a perp stands in for. The perp trades around the clock, but charts follow the market's own
// sessions, as other platforms chart it, so its bars and indicators match theirs.
const MARKET_HOURS: Record<string, MarketHours> = {
  NDX: EQUITY_FUTURES_HOURS,
  SPX: EQUITY_FUTURES_HOURS,
  N225: FUTURES_HOURS,
  BRENT: BRENT_HOURS,
  WTI: FUTURES_HOURS,
  HEATOIL: FUTURES_HOURS,
  NATGAS: FUTURES_HOURS,
  GOLD: FUTURES_HOURS,
  SILVER: FUTURES_HOURS,
  PLATINUM: FUTURES_HOURS,
  PALLADIUM: FUTURES_HOURS,
  COPPER: FUTURES_HOURS,
  EURUSD: FOREX_HOURS,
  GBPUSD: FOREX_HOURS,
  USDJPY: FOREX_HOURS,
};

export const indexHours = (id: string): MarketHours | undefined => {
  const info = indexInfo(id);
  return info?.perp ? MARKET_HOURS[info.ticker] : undefined;
};

const DAILY_SOURCES: Record<string, string> = { bist: 'Borsa Istanbul', bistfund: 'Borsa Istanbul', cboe: 'Cboe', cot: 'CFTC', ecb: 'ECB rates', ounce: 'ETF ounce price' };
const dailySource = (i: IndexInfo) => DAILY_SOURCES[i.fred?.split(':')[0] ?? ''] ?? 'FRED';

export const indexSource = (id: string) => {
  const series = indexFred(id);
  return series ? (DAILY_SOURCES[series.split(':')[0]] ?? 'FRED') : 'Daily';
};

export const indexNote = (i: IndexInfo) =>
  i.perp ? 'Perp proxy' : i.etf ? 'ETF-based' : i.monthly ? 'Monthly, FRED' : `Daily, ${dailySource(i)}`;

export function marketZone(id: string): ExchangeZone {
  const { market } = parseSymbol(id);
  if (market === 'spread') {
    const zones = new Set((spreadOf(id)?.legs ?? []).map(marketZone));
    return zones.size === 1 ? [...zones][0] : 'utc';
  }
  return market === 'us' || (market === 'index' && indexEtf(id)) ? 'new-york' : 'utc';
}

export function marketDay(id: string): (t: number) => number {
  const hours = indexHours(id);
  if (hours) {
    return (t) => tradingDay(hours, t);
  }
  return marketZone(id) === 'new-york' ? newYorkDay : utcDay;
}

export function indexSymbol(i: IndexInfo): SymbolInfo {
  const etf = i.etf && `≈ ${parseSymbol(i.etf.symbol).ticker} × ${i.etf.scale}`;
  const source = i.perp ? (i.fred ? `live perp, ${dailySource(i)} history` : 'live perp') : i.monthly ? 'monthly, FRED' : `daily, ${dailySource(i)}`;
  return {
    id: symbolId(INDEX_EXCHANGE, i.ticker),
    ticker: i.ticker,
    exchange: INDEX_EXCHANGE,
    market: 'index',
    alias: i.alias,
    name: `${i.name} · ${etf ?? source}`,
    note: indexNote(i),
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function searchIndices(query: string): SymbolInfo[] {
  const q = plain(query);
  if (!q) {
    return [];
  }
  const keys = (i: IndexInfo) => [i.ticker, i.alias, i.name, ...i.name.split(' '), ...(i.keywords ?? [])].map(plain);
  return INDICES.filter((i) => keys(i).some((k) => k.startsWith(q))).map(indexSymbol);
}
