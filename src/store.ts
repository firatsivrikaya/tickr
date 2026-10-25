import type { ChartType } from './chart/Chart';
import type { ZonePreference } from './chart/timeZone';
import type { CryptoSource } from './data/cryptoFeed';
import type { ScaleMode } from './chart/scales';
import { newId, type Drawing, type DrawingKind, type DrawingStyle, type Tool } from './chart/drawings';
import { parseSymbol, qualify } from './data/symbols';
import { isInterval, type Interval } from './data/intervals';
import { isLayout, paneCount, type Layout } from './layouts';
import type { Alert, AlertEvent } from './alerts';
import type { IndicatorInstance } from './indicators/registry';
import { read, write } from './storage';

export interface WatchlistData {
  id: string;
  name: string;
  symbols: string[];
  collapsed?: boolean;
}

// Colour flags on symbols, by symbol id: an index into FLAG_COLORS.
export type Flags = Record<string, number>;

const FLAGS_KEY = 'tickr:flags:v1';

export function loadFlags(): Flags {
  const saved = read<Record<string, unknown>>(FLAGS_KEY);
  return saved && typeof saved === 'object'
    ? Object.fromEntries(Object.entries(saved).filter((e): e is [string, number] => Number.isInteger(e[1]) && (e[1] as number) >= 0 && (e[1] as number) < 7))
    : {};
}

export const saveFlags = (flags: Flags) => write(FLAGS_KEY, flags);

export interface PaneSettings {
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  indicators: IndicatorInstance[];
  scaleMode: ScaleMode;
  comparisons: { id: string; hidden?: boolean }[];
  // Off by default, as on most charting platforms: stock charts show the regular session unless asked.
  showExtendedHours: boolean;
  legendCollapsed: boolean;
  // A fixed Renko box size; null sizes it by ATR.
  renkoBox: number | null;
}

export type { Layout };

export interface Settings {
  panes: PaneSettings[];
  layout: Layout;
  activePane: number;
  syncSymbol: boolean;
  syncCrosshair: boolean;
  syncInterval: boolean;
  syncTime: boolean;
  volume: boolean;
  theme: 'dark' | 'light';
  // The operating system's interface font, or Inter, bundled with tickr.
  typeface: 'system' | 'inter';
  watchlists: WatchlistData[];
  activeWatchlist: string;
  sidebar: boolean;
  sidebarWidth: number;
  // The tool each split button on the drawing rail last had.
  groupTools: Record<ToolGroup, Tool>;
  magnet: boolean;
  // Time left until the latest bar closes, under its price on the scale.
  countdown: boolean;
  // On touch, drawings take their points a little above the finger, which would otherwise hide them.
  touchOffset: boolean;
  // Earnings, dividend and split markers on stock charts.
  events: boolean;
  // A line at the average cost of what the portfolio holds, on that symbol's charts.
  holdingLine: boolean;
  // Liquidation bubbles on perpetual futures charts.
  liquidations: boolean;
  // The live order book drawn as a heatmap behind crypto charts.
  orderBook: boolean;
  // Where crypto spot prices come from: Binance with OKX standing in while it is down, or always one of them.
  cryptoSource: CryptoSource;
  drawingStyles: Partial<Record<DrawingKind, DrawingStyle>>;
  drawingsHidden: boolean;
  favoriteIntervals: Interval[];
  currentLayout: string | null;
  timeZone: ZonePreference;
}

export interface SavedLayout {
  id: string;
  name: string;
  updated: number;
  layout: Layout;
  activePane: number;
  syncSymbol: boolean;
  syncCrosshair: boolean;
  syncInterval: boolean;
  syncTime: boolean;
  panes: PaneSettings[];
}

export interface IndicatorTemplate {
  id: string;
  name: string;
  indicators: Omit<IndicatorInstance, 'uid'>[];
}

export type ToolGroup = 'cursor' | 'line' | 'fib' | 'pattern' | 'shape' | 'measure' | 'note';
const GROUP_TOOLS: Record<ToolGroup, Tool> = {
  cursor: 'cursor',
  line: 'trend',
  fib: 'fib',
  pattern: 'xabcd',
  shape: 'rect',
  measure: 'measure',
  note: 'text',
};

type StoredSettings = Partial<Settings> & Partial<PaneSettings>;

interface LegacySettings extends Omit<StoredSettings, 'indicators'> {
  indicators?: string[];
  watchlist?: string[];
}

const KEY = 'tickr:settings:v2';
export const SIDEBAR_WIDTH = 340;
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

// Bundled community scripts were first saved under ids that included their authors' names.
const RENAMED_SCRIPTS: Record<string, string> = {
  kivancsupertrend: 'supertrend',
  kivancpmax: 'pmax',
  kivancott: 'ott',
  kivancalphatrend: 'alphatrend',
  evergethalftrend: 'halftrend',
  evergetchandelier: 'chandelier',
  rangefilterdw: 'rangefilter',
  squeezelazybear: 'squeeze',
  wavetrendlazybear: 'wavetrend',
  vixfixcm: 'vixfix',
};
const renamed = (id: string) => (id.startsWith('script:') ? `script:${RENAMED_SCRIPTS[id.slice(7)] ?? id.slice(7)}` : id);
const withCurrentIds = <T extends { id: string }>(list: T[]) => list.map((i) => ({ ...i, id: renamed(i.id) }));

const CRYPTO = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT'].map(qualify);
const STOCKS = ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NASDAQ:NVDA', 'NASDAQ:AMZN', 'NASDAQ:GOOGL', 'NASDAQ:META', 'NASDAQ:TSLA', 'ARCA:SPY', 'NASDAQ:QQQ'];

export function paneSettings(from: Partial<PaneSettings> = {}): PaneSettings {
  return {
    symbol: qualify(from.symbol ?? CRYPTO[0]),
    interval: isInterval(from.interval) ? from.interval : '1h',
    chartType: from.chartType ?? 'candles',
    indicators: from.indicators ? withCurrentIds(from.indicators) : [instance('ema', { length: 50 })],
    scaleMode: from.scaleMode ?? 'linear',
    comparisons: from.comparisons ?? [],
    showExtendedHours: from.showExtendedHours === true,
    legendCollapsed: from.legendCollapsed === true,
    renkoBox: typeof from.renkoBox === 'number' && from.renkoBox > 0 ? from.renkoBox : null,
  };
}

function defaults(): Settings {
  const list = { id: newId(), name: 'Crypto', symbols: CRYPTO };
  return {
    panes: [paneSettings()],
    layout: '1',
    activePane: 0,
    syncSymbol: false,
    syncCrosshair: true,
    syncInterval: false,
    syncTime: false,
    volume: true,
    theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
    typeface: 'system',
    watchlists: [list, { id: newId(), name: 'US stocks', symbols: STOCKS }],
    activeWatchlist: list.id,
    sidebar: window.innerWidth > 820,
    sidebarWidth: SIDEBAR_WIDTH,
    groupTools: { ...GROUP_TOOLS },
    magnet: false,
    countdown: true,
    touchOffset: false,
    events: true,
    holdingLine: true,
    liquidations: true,
    orderBook: false,
    cryptoSource: 'auto',
    drawingStyles: {},
    drawingsHidden: false,
    favoriteIntervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'],
    currentLayout: null,
    timeZone: 'exchange',
  };
}

function migrateLegacy(old: LegacySettings): StoredSettings {
  const { indicators, watchlist, ...rest } = old;
  const out: StoredSettings = rest;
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
  const current = read<StoredSettings>(KEY);
  const stored = current ?? migrateLegacy(read<LegacySettings>(LEGACY_KEY) ?? {});
  const { symbol, interval, chartType, indicators, scaleMode, comparisons, ...rest } = stored;
  const base = defaults();
  const s: Settings = { ...base, ...rest };
  const legacyPane = { symbol, interval, chartType, indicators, scaleMode, comparisons };
  Object.assign(s, fitPanes(s.layout, stored.panes?.length ? stored.panes : [legacyPane], s.activePane));
  s.watchlists = s.watchlists.map((w) => ({ ...w, symbols: w.symbols.map(qualify) }));
  if (s.watchlists.length === 0) {
    s.watchlists = base.watchlists;
  }
  if (!['exchange', 'local', 'utc'].includes(s.timeZone)) {
    s.timeZone = 'exchange';
  }
  if (!['auto', 'binance', 'okx'].includes(s.cryptoSource)) {
    s.cryptoSource = 'auto';
  }
  if (s.typeface !== 'inter') {
    s.typeface = 'system';
  }
  delete (s as { font?: unknown }).font;
  if (!Number.isFinite(s.sidebarWidth)) {
    s.sidebarWidth = SIDEBAR_WIDTH;
  }
  const { lineTool } = stored as { lineTool?: Tool };
  s.groupTools = { ...GROUP_TOOLS, ...(lineTool ? { line: lineTool } : {}), ...stored.groupTools };
  s.favoriteIntervals = Array.isArray(s.favoriteIntervals) ? [...new Set(s.favoriteIntervals.filter(isInterval))] : base.favoriteIntervals;
  if (!s.watchlists.some((w) => w.id === s.activeWatchlist)) {
    s.activeWatchlist = s.watchlists[0].id;
  }
  if (!current || !current.panes) {
    saveSettings(s);
  }
  return s;
}

function fitPanes(layout: unknown, stored: Partial<PaneSettings>[], activePane: unknown) {
  const fitted: Layout = isLayout(layout) ? layout : '1';
  const panes = stored.map(paneSettings);
  while (panes.length < paneCount(fitted)) {
    panes.push(paneSettings(panes[0]));
  }
  panes.length = paneCount(fitted);
  const active = typeof activePane === 'number' ? activePane : 0;
  return { layout: fitted, panes, activePane: Math.min(Math.max(0, active), panes.length - 1) };
}

export const saveSettings = (s: Settings) => write(KEY, s);

export function loadLayouts(): SavedLayout[] {
  const stored = read<Partial<SavedLayout>[]>('tickr:layouts:v1');
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .filter((l) => typeof l?.id === 'string' && typeof l.name === 'string' && Array.isArray(l.panes) && l.panes.length)
    .map((l) => ({
      id: l.id!,
      name: l.name!,
      updated: l.updated ?? 0,
      syncSymbol: !!l.syncSymbol,
      syncCrosshair: l.syncCrosshair ?? true,
      syncInterval: !!l.syncInterval,
      syncTime: !!l.syncTime,
      ...fitPanes(l.layout, l.panes!, l.activePane),
    }));
}
export const saveLayouts = (layouts: SavedLayout[]) => write('tickr:layouts:v1', layouts);

export function loadTemplates(): IndicatorTemplate[] {
  const stored = read<IndicatorTemplate[]>('tickr:indicator-templates:v1');
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .filter((t) => typeof t?.id === 'string' && typeof t.name === 'string' && Array.isArray(t.indicators))
    .map((t) => ({ ...t, indicators: withCurrentIds(t.indicators) }));
}
export const saveTemplates = (templates: IndicatorTemplate[]) => write('tickr:indicator-templates:v1', templates);
export const loadAlerts = () =>
  (read<Alert[]>('tickr:alerts:v1') ?? []).map((a) => (a.study ? { ...a, study: { ...a.study, id: renamed(a.study.id) } } : a));
export const saveAlerts = (alerts: Alert[]) => write('tickr:alerts:v1', alerts);
export const loadAlertLog = () => read<AlertEvent[]>('tickr:alert-log:v1') ?? [];
export const saveAlertLog = (log: AlertEvent[]) => write('tickr:alert-log:v1', log.slice(0, 100));
export const loadDrawings = (symbol: string) =>
  read<Drawing[]>(DRAWINGS_KEY(symbol)) ??
  (parseSymbol(symbol).market === 'crypto' ? read<Drawing[]>(DRAWINGS_KEY(parseSymbol(symbol).ticker)) : null) ??
  [];
export const saveDrawings = (symbol: string, d: Drawing[]) => write(DRAWINGS_KEY(symbol), d);
