import type { ChartType } from './chart/Chart';
import type { ZonePreference } from './chart/timeZone';
import type { CryptoSource } from './data/cryptoFeed';
import { SCALE_MODES, type ScaleMode } from './chart/scales';
import { defaultLook, parseLook, type ChartLook } from './chart/look';
import { newId, type Drawing, type DrawingKind, type DrawingStyle, type Tool } from './chart/drawings';
import { parseSymbol, qualify } from './data/symbols';
import { isInterval, type Interval } from './data/intervals';
import { isLayout, paneCount, parseSplits, type Layout } from './layouts';
import type { Alert, AlertEvent } from './alerts';
import type { OptionsOverlay } from './chart/optionsLayer';
import type { IndicatorInstance } from './indicators/registry';
import { drawingsKey, KEYS, noteKey } from './keys';
import { read, write } from './storage';

export interface WatchlistData {
  id: string;
  name: string;
  symbols: string[];
  collapsed?: boolean;
}

export const WATCHLIST_COLUMNS = ['change', 'changePct', 'volume', 'extended', 'cap', 'pe', 'yield'] as const;
export type WatchlistColumn = (typeof WATCHLIST_COLUMNS)[number];

export type Flags = Record<string, number>;

export function loadFlags(): Flags {
  const saved = read<Record<string, unknown>>(KEYS.flags);
  return saved && typeof saved === 'object'
    ? Object.fromEntries(Object.entries(saved).filter((e): e is [string, number] => Number.isInteger(e[1]) && (e[1] as number) >= 0 && (e[1] as number) < 7))
    : {};
}

export const saveFlags = (flags: Flags) => write(KEYS.flags, flags);

export interface PaneSettings {
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  indicators: IndicatorInstance[];
  scaleMode: ScaleMode;
  scaleFlipped: boolean;
  comparisons: { id: string; hidden?: boolean }[];
  showExtendedHours: boolean;
  adjustDividends: boolean;
  legendCollapsed: boolean;
  renkoBox: number | null;
  options?: Partial<OptionsOverlay>;
}

export type { Layout };

export interface Settings {
  panes: PaneSettings[];
  layout: Layout;
  splits: number[] | null;
  activePane: number;
  syncSymbol: boolean;
  syncCrosshair: boolean;
  syncInterval: boolean;
  syncTime: boolean;
  volume: boolean;
  theme: 'dark' | 'light';
  look: ChartLook;
  typeface: 'system' | 'inter';
  watchlists: WatchlistData[];
  activeWatchlist: string;
  sidebar: boolean;
  sidebarWidth: number;
  groupTools: Record<ToolGroup, Tool>;
  magnet: boolean;
  countdown: boolean;
  touchOffset: boolean;
  events: boolean;
  holdingLine: boolean;
  tradeMarks: boolean;
  watchlistColumns: string[];
  liquidations: boolean;
  orderBook: boolean;
  cryptoSource: CryptoSource;
  drawingStyles: Partial<Record<DrawingKind, DrawingStyle>>;
  drawingsHidden: boolean;
  favoriteIntervals: Interval[];
  currentLayout: string | null;
  timeZone: ZonePreference;
}

const CHART_FIELDS = ['panes', 'layout', 'splits', 'activePane', 'currentLayout', 'syncSymbol', 'syncCrosshair', 'syncInterval', 'syncTime', 'sidebar', 'sidebarWidth', 'activeWatchlist', 'drawingsHidden'] as const;
const CHART = new Set<string>(CHART_FIELDS);
export type ChartState = Pick<Settings, (typeof CHART_FIELDS)[number]>;
export type Preferences = Omit<Settings, keyof ChartState>;

export interface SavedLayout {
  id: string;
  name: string;
  updated: number;
  layout: Layout;
  splits: number[] | null;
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
  indicators: (Omit<IndicatorInstance, 'uid'> & { uid?: string })[];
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

export const SIDEBAR_WIDTH = 340;

const instance = (id: string, params: Record<string, number> = {}): IndicatorInstance => ({ uid: newId(), id, params });

const LEGACY_INDICATORS: Record<string, IndicatorInstance['id'] | [string, Record<string, number>]> = {
  sma20: ['sma', { length: 20 }],
  ema50: ['ema', { length: 50 }],
  ema200: ['ema', { length: 200 }],
  rsi14: 'rsi',
  adx: 'dmi',
};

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

const STOCKS = ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NASDAQ:NVDA', 'NASDAQ:AMZN', 'NASDAQ:GOOGL', 'NASDAQ:META', 'NASDAQ:TSLA', 'ARCA:SPY', 'NASDAQ:QQQ'];

export function paneSettings(from: Partial<PaneSettings> = {}): PaneSettings {
  return {
    symbol: qualify(from.symbol ?? STOCKS[0]),
    interval: isInterval(from.interval) ? from.interval : '1h',
    chartType: from.chartType ?? 'candles',
    indicators: Array.isArray(from.indicators) ? withCurrentIds(from.indicators) : [instance('ema', { length: 50 })],
    scaleMode: from.scaleMode && SCALE_MODES.includes(from.scaleMode) ? from.scaleMode : 'linear',
    scaleFlipped: from.scaleFlipped === true,
    comparisons: Array.isArray(from.comparisons) ? from.comparisons : [],
    showExtendedHours: from.showExtendedHours === true,
    adjustDividends: from.adjustDividends === true,
    legendCollapsed: from.legendCollapsed === true,
    renkoBox: typeof from.renkoBox === 'number' && from.renkoBox > 0 ? from.renkoBox : null,
    options: from.options,
  };
}

function defaults(): Settings {
  const list = { id: newId(), name: 'US stocks', symbols: STOCKS };
  return {
    panes: [paneSettings()],
    layout: '1',
    splits: null,
    activePane: 0,
    syncSymbol: false,
    syncCrosshair: true,
    syncInterval: false,
    syncTime: false,
    volume: true,
    theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
    look: defaultLook(),
    typeface: 'inter',
    watchlists: [list],
    activeWatchlist: list.id,
    sidebar: window.innerWidth > 820,
    sidebarWidth: SIDEBAR_WIDTH,
    groupTools: { ...GROUP_TOOLS },
    magnet: false,
    countdown: true,
    touchOffset: false,
    events: true,
    holdingLine: true,
    tradeMarks: true,
    watchlistColumns: ['change', 'changePct'],
    liquidations: true,
    orderBook: false,
    cryptoSource: 'auto',
    drawingStyles: {},
    drawingsHidden: false,
    favoriteIntervals: ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w', '1M'],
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
  const current = read<StoredSettings>(KEYS.settings);
  const chart = read<Partial<ChartState>>(KEYS.chart);
  const held = chart && typeof chart === 'object' && !Array.isArray(chart) ? chart : null;
  const stored: StoredSettings = { ...(current ?? migrateLegacy(read<LegacySettings>(KEYS.legacySettings) ?? {})), ...held };
  const { symbol, interval, chartType, indicators, scaleMode, comparisons, ...rest } = stored;
  const base = defaults();
  const s: Settings = { ...base, ...rest };
  const legacyPane = { symbol, interval, chartType, indicators, scaleMode, comparisons };
  const panes = Array.isArray(stored.panes) ? stored.panes.filter((p) => p && typeof p === 'object') : [];
  Object.assign(s, fitPanes(s.layout, panes.length ? panes : [legacyPane], s.activePane));
  s.splits = parseSplits(stored.splits, s.layout);
  const lists = Array.isArray(s.watchlists) ? s.watchlists : [];
  s.watchlists = lists.filter((w) => typeof w?.id === 'string' && Array.isArray(w.symbols)).map((w) => ({ ...w, symbols: w.symbols.map(qualify) }));
  if (s.watchlists.length === 0) {
    s.watchlists = base.watchlists;
  }
  if (!['exchange', 'local', 'utc'].includes(s.timeZone)) {
    s.timeZone = 'exchange';
  }
  if (!['auto', 'binance', 'okx'].includes(s.cryptoSource)) {
    s.cryptoSource = 'auto';
  }
  if (s.typeface !== 'system') {
    s.typeface = 'inter';
  }
  s.look = parseLook(stored.look);
  delete (s as { font?: unknown }).font;
  if (!Number.isFinite(s.sidebarWidth)) {
    s.sidebarWidth = SIDEBAR_WIDTH;
  }
  if (!Array.isArray(stored.watchlistColumns)) {
    const { watchlistFundamentals } = stored as { watchlistFundamentals?: boolean };
    s.watchlistColumns = [...base.watchlistColumns, ...(watchlistFundamentals ? ['cap', 'pe', 'yield'] : [])];
  }
  const { lineTool } = stored as { lineTool?: Tool };
  s.groupTools = { ...GROUP_TOOLS, ...(lineTool ? { line: lineTool } : {}), ...stored.groupTools };
  s.favoriteIntervals = Array.isArray(s.favoriteIntervals) ? [...new Set(s.favoriteIntervals.filter(isInterval))] : base.favoriteIntervals;
  if (!s.watchlists.some((w) => w.id === s.activeWatchlist)) {
    s.activeWatchlist = s.watchlists[0].id;
  }
  if (!held) {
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

export function saveSettings(s: Settings) {
  const preferences: Record<string, unknown> = {};
  const chart: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(s)) {
    (CHART.has(field) ? chart : preferences)[field] = value;
  }
  write(KEYS.settings, preferences);
  write(KEYS.chart, chart);
}

export function loadLayouts(): SavedLayout[] {
  const stored = read<Partial<SavedLayout>[]>(KEYS.layouts);
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .filter((l) => typeof l?.id === 'string' && typeof l.name === 'string' && Array.isArray(l.panes) && l.panes.length)
    .map((l) => ({
      splits: parseSplits(l.splits, isLayout(l.layout) ? l.layout : '1'),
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
export const saveLayouts = (layouts: SavedLayout[]) => write(KEYS.layouts, layouts);

export function loadTemplates(): IndicatorTemplate[] {
  const stored = read<IndicatorTemplate[]>(KEYS.templates);
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored
    .filter((t) => typeof t?.id === 'string' && typeof t.name === 'string' && Array.isArray(t.indicators))
    .map((t) => ({ ...t, indicators: withCurrentIds(t.indicators) }));
}
export const saveTemplates = (templates: IndicatorTemplate[]) => write(KEYS.templates, templates);
export const loadAlerts = () =>
  [read<Alert[]>(KEYS.alerts)].flatMap((list) => (Array.isArray(list) ? list : [])).map((a) => (a.study ? { ...a, study: { ...a.study, id: renamed(a.study.id) } } : a));
export const saveAlerts = (alerts: Alert[]) => write(KEYS.alerts, alerts);
export const loadAlertLog = () => read<AlertEvent[]>(KEYS.alertLog) ?? [];
export const saveAlertLog = (log: AlertEvent[]) => write(KEYS.alertLog, log.slice(0, 100));
export const loadDrawings = (symbol: string) =>
  read<Drawing[]>(drawingsKey(symbol)) ??
  (parseSymbol(symbol).market === 'crypto' ? read<Drawing[]>(drawingsKey(parseSymbol(symbol).ticker)) : null) ??
  [];
export function loadNote(symbol: string) {
  const note = read(noteKey(symbol));
  return typeof note === 'string' ? note : '';
}
export const saveNote = (symbol: string, note: string) => write(noteKey(symbol), note);
export const saveDrawings = (symbol: string, d: Drawing[]) => write(drawingsKey(symbol), d);
