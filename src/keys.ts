import { TRADES_KEY } from '../shared/trades';

// Where a key lives decides what the server shares, what a backup holds, and what tabs of one browser merge.
export type Scope =
  | 'synced' // every device, through the server; in backups; merged across tabs
  | 'local' // this browser's view of things; in backups; merged across tabs
  | 'copy' // this browser's copy of what the server owns; in backups
  | 'state' // this browser's sync and restore bookkeeping; never leaves it
  | 'cache'; // fetched again when missing; dropped to make room when storage is full

const scopes = new Map<string, Scope>();
const at =
  (scope: Scope) =>
  <K extends string>(key: K): K => {
    scopes.set(key, scope);
    return key;
  };
const synced = at('synced');
const local = at('local');
const copy = at('copy');
const state = at('state');
const cache = at('cache');

export const KEYS = {
  settings: synced('tickr:settings:v2'),
  legacySettings: synced('tickr:settings:v1'),
  flags: synced('tickr:flags:v1'),
  layouts: synced('tickr:layouts:v1'),
  templates: synced('tickr:indicator-templates:v1'),
  scripts: synced('tickr:scripts:v1'),
  screener: synced('tickr:screener:v1'),
  holdingsOrder: synced('tickr:portfolio:order'),
  legacyHoldings: synced('tickr:portfolio:v1'),

  chart: local('tickr-chart'),
  infoView: local('tickr:info:view'),
  chartTabView: local('tickr:chart-tab:view'),
  tradeView: local('tickr:trade:view'),
  flowStep: local('tickr:flow:step'),
  flowMinimum: local('tickr:flow:minimum'),
  onChartFolded: local('tickr:indicators:on-chart-folded'),
  strategyFolded: local('tickr:strategy-folded'),
  statement: local('tickr:portfolio:statement'),
  gainView: local('tickr:portfolio:gain-view'),
  portfolioRange: local('tickr:portfolio:range'),
  portfolioPeriod: local('tickr:portfolio:period'),
  portfolioChart: local('tickr:portfolio:chart'),
  portfolioBenchmark: local('tickr:portfolio:benchmark'),
  portfolioCollapsed: local('tickr:portfolio:collapsed'),
  holdingsSort: local('tickr:portfolio:sort'),

  alerts: copy('tickr:alerts:v1'),
  alertLog: copy('tickr:alert-log:v1'),
  trades: copy(TRADES_KEY),

  syncState: state('tickr-sync'),
  syncBase: state('tickr-sync-base'),
  autosave: state('tickr-autosave'),
  alertsMigrated: state('tickr:alerts:migrated'),
  tradesOutbox: state('tickr-trades-outbox'),
  tradesStore: state('tickr-trades-store'),
  tradesRestored: state('tickr-trades-restored'),
  tradesVersion: state('tickr-trades-version'), // before stores had ids, a device knew its store by the version it last saw
  restoreUndo: state('tickr-restore-undo'),
  restorePending: state('tickr-restore-pending'),

  calendar: cache('tickr-us-calendar'),
  watchlistPrices: cache('tickr-watchlist-prices'),
  watchlistFundamentals: cache('tickr-watchlist-fundamentals'),
  splits: cache('tickr-portfolio-splits'),
  portfolioHistory: cache('tickr:portfolio:history'),
};

const DRAWINGS = 'tickr:drawings:v1:';
export const drawingsKey = (symbol: string) => `${DRAWINGS}${symbol}`;

// A key this version doesn't know comes from another version: under `tickr:` it may be on the server, so it is
// carried like a synced one rather than deleted; anything else stays on the device.
export const scopeOf = (key: string): Scope => scopes.get(key) ?? (key.startsWith('tickr:') ? 'synced' : 'state');
export const isSynced = (key: string) => scopeOf(key) === 'synced';
export const isBackedUp = (key: string) => ['synced', 'local', 'copy'].includes(scopeOf(key));
// Read once at start and held in memory, so another tab's change has to be merged in rather than written over.
export const isHeldByTabs = (key: string) => ['synced', 'local'].includes(scopeOf(key));
export const cacheKeys = () => [...scopes].filter(([, scope]) => scope === 'cache').map(([key]) => key);
