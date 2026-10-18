import type { ChartType } from './chart/Chart';
import type { Drawing } from './chart/drawings';
import { INTERVALS, type Interval } from './data/types';

export interface Settings {
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  indicators: string[];
  volume: boolean;
  theme: 'dark' | 'light';
  watchlist: string[];
}

const KEY = 'tickr:settings:v1';
const DRAWINGS_KEY = (symbol: string) => `tickr:drawings:v1:${symbol}`;

const DEFAULTS: Settings = {
  symbol: 'BTCUSDT',
  interval: '1h',
  chartType: 'candles',
  indicators: ['ema50'],
  volume: true,
  theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
  watchlist: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT'],
};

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

export function loadSettings(): Settings {
  const s = { ...DEFAULTS, ...read<Partial<Settings>>(KEY) };
  if (!INTERVALS.includes(s.interval)) s.interval = DEFAULTS.interval;
  return s;
}

export const saveSettings = (s: Settings) => write(KEY, s);
export const loadDrawings = (symbol: string) => read<Drawing[]>(DRAWINGS_KEY(symbol)) ?? [];
export const saveDrawings = (symbol: string, d: Drawing[]) => write(DRAWINGS_KEY(symbol), d);
