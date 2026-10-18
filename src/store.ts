import type { ChartType } from './chart/Chart';
import type { ScaleMode } from './chart/scales';
import { newId, type Drawing, type DrawingKind, type DrawingStyle } from './chart/drawings';
import { parseSymbol, qualify } from './data/symbols';
import { INTERVALS, type Interval } from './data/types';
import type { Alert, AlertEvent } from './alerts';
import type { IndicatorInstance } from './indicators/registry';

export interface WatchlistData {
  id: string;
  name: string;
  symbols: string[];
}

export interface Settings {
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  indicators: IndicatorInstance[];
  volume: boolean;
  theme: 'dark' | 'light';
  watchlists: WatchlistData[];
  activeWatchlist: string;
  sidebar: boolean;
  lineTool: LineTool;
  magnet: boolean;
  scaleMode: ScaleMode;
  drawingStyles: Partial<Record<DrawingKind, DrawingStyle>>;
  drawingsHidden: boolean;
  comparisons: { id: string; hidden?: boolean }[];
}

export type LineTool = 'trend' | 'ray' | 'extended' | 'arrow' | 'channel' | 'hline' | 'vline';

interface LegacySettings extends Omit<Partial<Settings>, 'indicators'> {
  indicators?: string[];
  watchlist?: string[];
}

const KEY = 'tickr:settings:v2';
const LEGACY_KEY = 'tickr:settings:v1';
const DRAWINGS_KEY = (symbol: string) => `tickr:drawings:v1:${symbol}`;

const instance = (id: string, params: Record<string, number> = {}): IndicatorInstance => ({ uid: newId(), id, params });

const LEGACY_INDICATORS: Record<string, IndicatorInstance['id'] | [string, Record<string, number>]> = {
  sma20: ['sma', { length: 20 }],
  ema50: ['ema', { length: 50 }],
  ema200: ['ema', { length: 200 }],
  rsi14: 'rsi',
  adx: 'dmi',
};

const CRYPTO = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT'].map(qualify);
const STOCKS = ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NASDAQ:NVDA', 'NASDAQ:AMZN', 'NASDAQ:GOOGL', 'NASDAQ:META', 'NASDAQ:TSLA', 'ARCA:SPY', 'NASDAQ:QQQ'];

function defaults(): Settings {
  const list = { id: newId(), name: 'Crypto', symbols: CRYPTO };
  return {
    symbol: CRYPTO[0],
    interval: '1h',
    chartType: 'candles',
    indicators: [instance('ema', { length: 50 })],
    volume: true,
    theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
    watchlists: [list, { id: newId(), name: 'US stocks', symbols: STOCKS }],
    activeWatchlist: list.id,
    sidebar: window.innerWidth > 820,
    lineTool: 'trend',
    magnet: false,
    scaleMode: 'linear',
    drawingStyles: {},
    drawingsHidden: false,
    comparisons: [],
  };
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function migrate(old: LegacySettings): Partial<Settings> {
  const { indicators, watchlist, ...rest } = old;
  const out: Partial<Settings> = rest;
  if (indicators) {
    out.indicators = indicators.map((id) => {
      const mapped = LEGACY_INDICATORS[id] ?? id;
      return typeof mapped === 'string' ? instance(mapped) : instance(mapped[0], mapped[1]);
    });
  }
  if (watchlist) {
    const list = { id: newId(), name: 'Crypto', symbols: watchlist };
    out.watchlists = [list];
    out.activeWatchlist = list.id;
  }
  return out;
}

export function loadSettings(): Settings {
  const current = read<Partial<Settings>>(KEY);
  const s = { ...defaults(), ...(current ?? migrate(read<LegacySettings>(LEGACY_KEY) ?? {})) };
  if (!INTERVALS.includes(s.interval)) s.interval = '1h';
  s.symbol = qualify(s.symbol);
  s.watchlists = s.watchlists.map((w) => ({ ...w, symbols: w.symbols.map(qualify) }));
  if (s.watchlists.length === 0) s.watchlists = defaults().watchlists;
  if (!s.watchlists.some((w) => w.id === s.activeWatchlist)) s.activeWatchlist = s.watchlists[0].id;
  if (!current) saveSettings(s);
  return s;
}

export const saveSettings = (s: Settings) => write(KEY, s);
export const loadAlerts = () => read<Alert[]>('tickr:alerts:v1') ?? [];
export const saveAlerts = (alerts: Alert[]) => write('tickr:alerts:v1', alerts);
export const loadAlertLog = () => read<AlertEvent[]>('tickr:alert-log:v1') ?? [];
export const saveAlertLog = (log: AlertEvent[]) => write('tickr:alert-log:v1', log.slice(0, 100));
export const loadDrawings = (symbol: string) =>
  read<Drawing[]>(DRAWINGS_KEY(symbol)) ??
  (parseSymbol(symbol).market === 'crypto' ? read<Drawing[]>(DRAWINGS_KEY(parseSymbol(symbol).ticker)) : null) ??
  [];
export const saveDrawings = (symbol: string, d: Drawing[]) => write(DRAWINGS_KEY(symbol), d);
