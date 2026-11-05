import { INDEX_EXCHANGE, parseSymbol, symbolId, type SymbolInfo } from './symbols.ts';
import type { ExchangeZone } from './types.ts';
import { spreadOf } from './spreadFormula.ts';
import { BRENT_HOURS, FOREX_HOURS, FUTURES_HOURS, tradingDay, type MarketHours } from './marketSessions.ts';
import { newYorkDay, utcDay } from './sessions.ts';

// Markets tickr charts without a licence for their live data. Most follow a perpetual contract on Hyperliquid that
// tracks the market around the clock, many reaching back into a daily FRED series from before the perp listed, in the
// same units; some scale an ETF by the fraction of the index one share is designed to hold; the rest are daily series
// only.
export interface IndexInfo {
  ticker: string;
  alias: string;
  name: string;
  kind: 'index' | 'fund' | 'commodity' | 'forex' | 'rate' | 'crypto' | 'economy';
  keywords?: string[];
  // The Hyperliquid perpetual that tracks it, as "dex:COIN".
  perp?: string;
  etf?: { symbol: string; scale: number };
  // A daily series for the history before the perp, or for everything when there is no perp: FRED's, or another
  // source's by its prefix: Borsa Istanbul's ("bist:XU100"), Cboe's ("cboe:VIX"), or one from the ECB's rates
  // ("ecb:DXY").
  fred?: string;
  // FRED publishes it once a month, so it charts on monthly bars and up.
  monthly?: boolean;
  // Its source also has minute bars, 15 minutes delayed, so it charts intraday too.
  minutes?: boolean;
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
  { ...perp('index', 'NDX', 'Nasdaq 100', 'xyz:XYZ100', undefined, 'US100'), fred: 'NASDAQ100' },
  { ...perp('index', 'SPX', 'S&P 500', 'xyz:SP500', ['spx500'], 'US500'), fred: 'SP500' },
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
  { ticker: 'DJI', alias: 'US30', name: 'Dow Jones Industrial Average', kind: 'index', etf: { symbol: 'ARCA:DIA', scale: 100 } },
  { ticker: 'RUT', alias: 'US2000', name: 'Russell 2000', kind: 'index', etf: { symbol: 'ARCA:IWM', scale: 10 } },
  { ...perp('index', 'N225', 'Nikkei 225', 'xyz:JP225', undefined, 'JP225'), fred: 'NIKKEI225' },
  perp('index', 'KS200', 'KOSPI 200', 'xyz:KR200', ['kospi', 'korea'], 'KR200'),
  { ticker: 'VIX', alias: 'VIX', name: 'Cboe Volatility Index', kind: 'index', fred: 'cboe:VIX', minutes: true, keywords: ['volatility', 'fear'] },
  {
    ticker: 'DXY',
    alias: 'DXY',
    name: 'US Dollar Index',
    kind: 'forex',
    fred: 'ecb:DXY',
    keywords: ['dollar', 'dolar', 'usdx'],
  },
  { ...perp('commodity', 'BRENT', 'Brent crude oil', 'xyz:BRENTOIL', ['ukoil', 'oil', 'petrol', 'crude']), fred: 'DCOILBRENTEU' },
  { ...perp('commodity', 'WTI', 'WTI crude oil', 'xyz:CL', ['usoil', 'oil', 'petrol', 'crude']), fred: 'DCOILWTICO' },
  { ...perp('commodity', 'HEATOIL', 'Heating oil', 'xyz:HO', ['diesel', 'ulsd']), fred: 'DHOILNYH' },
  { ...perp('commodity', 'NATGAS', 'Natural gas', 'xyz:NATGAS', ['gas', 'ngas']), fred: 'DHHNGSP' },
  perp('commodity', 'GOLD', 'Gold', 'xyz:GOLD', ['xauusd', 'xau', 'altin']),
  perp('commodity', 'SILVER', 'Silver', 'xyz:SILVER', ['xagusd', 'xag', 'gumus']),
  perp('commodity', 'PLATINUM', 'Platinum', 'xyz:PLATINUM', ['xptusd', 'xpt', 'platin']),
  perp('commodity', 'PALLADIUM', 'Palladium', 'xyz:PALLADIUM', ['xpdusd', 'xpd']),
  perp('commodity', 'COPPER', 'Copper', 'xyz:COPPER', ['bakir']),
  { ...perp('forex', 'EURUSD', 'Euro / US dollar', 'xyz:EUR', ['eur', 'euro', 'fx', 'forex']), fred: 'DEXUSEU' },
  { ...perp('forex', 'GBPUSD', 'British pound / US dollar', 'xyz:GBP', ['gbp', 'cable', 'sterling', 'fx', 'forex']), fred: 'DEXUSUK' },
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
  economy('T10Y2Y', 'US 10-year minus 2-year Treasury spread, %', 'T10Y2Y', ['spread', 'curve', 'inversion']),
  economy('USDBROAD', 'US dollar index, broad trade-weighted', 'DTWEXBGS', ['dollar', 'dolar']),
];

export function indexInfo(id: string) {
  const { ticker, market } = parseSymbol(id);
  return market === 'index' ? INDICES.find((i) => i.ticker === ticker) : undefined;
}

export const indexEtf = (id: string) => indexInfo(id)?.etf ?? null;

export const indexFred = (id: string) => indexInfo(id)?.fred ?? null;

export const indexPerp = (id: string) => indexInfo(id)?.perp ?? null;

export const indexMonthly = (id: string) => !!indexInfo(id)?.monthly;

export const indexMinutes = (id: string) => !!indexInfo(id)?.minutes;

// The hours of the market a perp stands in for. The perp trades around the clock, but charts follow the market's own
// sessions, as other platforms chart it, so its bars and indicators match theirs.
const MARKET_HOURS: Record<string, MarketHours> = {
  NDX: FUTURES_HOURS,
  SPX: FUTURES_HOURS,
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

const DAILY_SOURCES: Record<string, string> = { bist: 'Borsa Istanbul', bistfund: 'Borsa Istanbul', cboe: 'Cboe', ecb: 'ECB rates' };
const dailySource = (i: IndexInfo) => DAILY_SOURCES[i.fred?.split(':')[0] ?? ''] ?? 'FRED';

export const indexSource = (id: string) => {
  const info = indexInfo(id);
  return info ? dailySource(info) : 'Daily';
};

export const indexNote = (i: IndexInfo) =>
  i.perp ? 'Perp proxy' : i.etf ? 'ETF-based' : i.monthly ? 'Monthly, FRED' : i.minutes ? `15 min delayed, ${dailySource(i)}` : `Daily, ${dailySource(i)}`;

// The clock a symbol's days follow. Perps trade around the clock on UTC days; ETF-based indices follow New York.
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
  const source = i.perp
    ? i.fred
      ? 'live perp, FRED history'
      : 'live perp'
    : i.monthly
      ? 'monthly, FRED'
      : i.minutes
        ? `15 min delayed, ${dailySource(i)}`
        : `daily, ${dailySource(i)}`;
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

// Matches the start of the ticker, the alias, the whole name or any word in it, ignoring punctuation and spaces, so
// "s&p", "sp500", "us100" and "nasdaq" all find what people mean.
export function searchIndices(query: string): SymbolInfo[] {
  const q = plain(query);
  if (!q) {
    return [];
  }
  const keys = (i: IndexInfo) => [i.ticker, i.alias, i.name, ...i.name.split(' '), ...(i.keywords ?? [])].map(plain);
  return INDICES.filter((i) => keys(i).some((k) => k.startsWith(q))).map(indexSymbol);
}
