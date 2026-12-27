import { reloadIfUpdated, WORKER_FAILED } from './staleBuild';
import './styles.css';
import './motion.css';
import { studyText, type AlertLine, type AlertStudy } from './alerts';
import { AlertCenter } from './alertCenter';
import type { AlertChoices, AlertSource } from './ui/alertDialog';
import { download } from './export';
import type { Backup } from './backup';
import { KEYS } from './keys';
import { takePendingRestore } from './pendingRestore';
import { SettingsSync } from './settingsSync';
import { BOXED, type ChartContextInfo, type ChartType, type TradeLine } from './chart/Chart';
import {
  DRAWING_COLORS,
  drawingPrices,
  labelable,
  flipPosition,
  isNote,
  isPointer,
  isPosition,
  newId,
  styleable,
  type DashStyle,
  type Drawing,
  type DrawingKind,
  type DrawingStyle,
  type Tool,
} from './chart/drawings';
import { formatDuration, formatPrice, pricePrecision } from './chart/format';
import type { LegendAction } from './chart/legend';
import type { ScaleMode } from './chart/scales';
import { setFontFamily, SYSTEM_FONTS } from './chart/fonts';
import { ChartData } from './data/chartData';
import { failoverMode } from './data/cryptoFeed';
import { createFeeds } from './data/feeds';
import { serverStream } from './data/serverStream';
import { shareConnections } from './data/streamTabs';
import type { ScreenerMarket } from './data/screener';
import { INDICES, indexEtf, indexInfo, indexSymbol } from './data/indices';
import { ScriptLibrary, scriptIndicatorId, type UserScript } from './scripts';
import { hashScript } from '../shared/scripts';
import type { Split, Ticker } from './data/types';
import { extendedQuote, headline, marketState } from './data/marketHours';
import { intervalLabel, intervalMs, intervalName, isTicks, parseInterval, parseMoment, type Interval } from './data/intervals';
import { INDEX_EXCHANGE, isPerpetual, parseSymbol, qualify, symbolId } from './data/symbols';
import {
  INDICATORS,
  defaultParams,
  fromOutside,
  paramsOf,
  indicatorById,
  registeredIndicators,
  seriesOf,
  withInstance,
  type IndicatorInstance,
} from './indicators/registry';
import { instanceLabel, keepSourced, linesOf, withNewIds } from './indicators/sources';
import { LAYOUTS, layoutIcon } from './layouts';
import type { Pane, PaneHost } from './pane';
import { PaneGrid } from './paneGrid';
import { holdingsOf, inKnownPortfolios, inTodaysShares, tradeMarks, type Splits } from './portfolio';
import type { Portfolio, Trade } from '../shared/trades';
import { TradeBook } from './tradeBook';
import { onWriteFailed, read, write } from './storage';
import {
  loadLayouts,
  loadNote,
  loadSettings,
  loadTemplates,
  saveDrawings,
  saveLayouts,
  saveNote,
  saveSettings,
  saveTemplates,
  type Layout,
  type IndicatorTemplate,
  type SavedLayout,
} from './store';
import { copyText, openOnPress, showContextMenu, type MenuItem } from './ui/contextMenu';
import { PhoneTabs } from './ui/phoneTabs';
import { framesLabel, shownOn, type Frames } from './frames';
import { framesItem } from './ui/framesMenu';
import { lazy } from './ui/lazy';
import type { ChartOptions } from './ui/chartSettings';
import { PaperClient } from './paperClient';
import { alertTargets, type AlertTarget } from './drawingAlerts';
import type { Command } from './ui/commandPalette';
import { timeframesFor } from './indicators/timeframe';
import { forgetUndo, toast, undoToast } from './ui/notify';
import { promptDialog } from './ui/prompt';
import { $, press } from './ui/dom';
import { Sidebar } from './ui/sidebar';
import { DrawingTools, groupOf, SHORTCUTS, toolInfo, TOOLS } from './ui/drawingTools';
import { Watchlist } from './ui/watchlist';
import { dateText } from '../shared/localeText';

const { feed, stocks, crypto } = createFeeds();
const chartData = new ChartData(feed);
onWriteFailed(() =>
  toast('Couldn’t save your change', 'This browser’s storage is full or blocked. It’s only kept until this page closes.'),
);

const settings = loadSettings();
crypto.setMode(failoverMode(settings.cryptoSource));
const movedOn = () => reloadIfUpdated(() => toast('tickr was updated', 'Loading the new version…'));
const loadFailed = () =>
  void movedOn().then((reloading) => {
    if (!reloading) {
      toast('Couldn’t open this', 'Check your connection and try again.');
    }
  });
for (const failure of ['vite:preloadError', WORKER_FAILED]) {
  window.addEventListener(failure, () => void movedOn());
}
let savedLayouts = loadLayouts();
const currentLayout = () => savedLayouts.find((l) => l.id === settings.currentLayout);
const persist = () => {
  saveSettings(settings);
  const open = currentLayout();
  document.querySelector('#layout-btn')?.setAttribute('title', open ? `Chart layout: ${open.name}` : 'Chart layout');
  const name = document.querySelector('#layout-name');
  if (name) {
    name.textContent = open?.name ?? '';
  }
  if (!open) {
    return;
  }
  captureLayout(open);
  saveLayouts(savedLayouts);
};

function captureLayout(target: SavedLayout) {
  target.updated = Date.now();
  target.layout = settings.layout;
  target.splits = settings.splits && [...settings.splits];
  target.activePane = settings.activePane;
  target.syncSymbol = settings.syncSymbol;
  target.syncCrosshair = settings.syncCrosshair;
  target.syncInterval = settings.syncInterval;
  target.syncTime = settings.syncTime;
  target.panes = structuredClone(settings.panes);
}
const linkedSymbol = new URLSearchParams(location.search).get('symbol')?.trim().toUpperCase();
if (linkedSymbol) {
  history.replaceState(null, '', location.pathname);
}
if (linkedSymbol?.includes(':')) {
  settings.panes[settings.activePane].symbol = qualify(linkedSymbol);
  persist();
}

async function openLinkedTicker(ticker: string) {
  const results = await feed.searchSymbols(ticker).catch(() => []);
  const match = results.find((r) => r.ticker === ticker);
  if (match) {
    selectSymbol(match.id);
  } else {
    toast(`${ticker} wasn't found`, 'Check the link, or look it up in symbol search.');
  }
}


const phone = matchMedia('(max-width: 820px), (hover: none) and (max-height: 500px)');
const handheld = matchMedia('(hover: none) and (max-width: 600px), (hover: none) and (max-height: 500px)');
const touchScreen = matchMedia('(hover: none)');

const toolChip = Object.assign(document.createElement('div'), { className: 'tool-chip', hidden: true });
toolChip.innerHTML = '<span></span><button class="btn">Cancel</button>';
toolChip.querySelector('button')!.addEventListener('click', () => active().chart.setTool('cursor'));
document.body.append(toolChip);

function showToolChip(tool: Tool) {
  toolChip.hidden = !handheld.matches || isPointer(tool) || tool === 'zoom';
  if (!toolChip.hidden) {
    toolChip.querySelector('span')!.textContent = `${toolInfo(tool)?.label ?? 'Drawing'} · tap or drag on the chart`;
  }
}
const active = () => grid.active;
const drawingTools = new DrawingTools({
  groupTools: () => settings.groupTools,
  select: (tool) => selectTool(tool),
  alert: () => void createAlert(),
  clear: () => clearDrawings(active()),
});

const host: PaneHost = {
  feed,
  data: chartData,
  stocks,
  persist,
  activate: (pane) => grid.activate(pane),
  onStatus: (pane) => {
    if (pane === active()) {
      renderStatus();
    }
  },
  onSessions: (pane) => {
    if (pane === active()) {
      renderMarket();
    }
  },
  onTitle: (pane, c) => {
    if (pane !== active()) {
      return;
    }
    titleClose = c.close;
    renderTitle();
    scheduleDataWindow();
  },
  onLoaded: (pane) => {
    pane.chart.setTradeLines(tradeLines(pane.symbol));
    pane.chart.setTradeMarks(settings.tradeMarks ? tradeMarks(trades, pane.symbol, shares(trades)) : []);
    scheduleSaveCharts();
    if (pane !== active()) {
      return;
    }
    paperPanel.current?.symbolChanged();
    ladder.current?.update();
    portfolioPanel.current?.symbolChanged();
    infoPanel.current?.update();
    renderToolbar();
    scheduleWarmUp();
  },
  onContextMenu: (pane, info) => showChartMenu(pane, info),
  onIndicatorAction: (pane, uid, action, x, y) => onIndicatorAction(pane, uid, action, x, y),
  onToolChange: (pane, tool) => {
    if (pane === active()) {
      drawingTools.render(tool);
      showToolChip(tool);
    }
  },
  onDrawingAdded: (pane, drawing) => {
    if (handheld.matches && pane === active()) {
      undoToast(`Added ${toolInfo(drawing.kind)?.label ?? DRAWING_NAMES[drawing.kind] ?? 'drawing'}`, () => pane.chart.undo(), true);
    }
  },
  onHistoryChange: (pane) => {
    forgetUndo();
    if (pane === active()) {
      renderUndo();
    }
  },
  onDrawingsChange: (pane, drawings) => {
    saveDrawings(pane.symbol, drawings);
    alerts.followDrawings(pane.symbol, drawings);
    for (const other of grid.panes) {
      if (other !== pane && other.symbol === pane.symbol) {
        other.chart.setDrawings(drawings);
      }
    }
    refreshObjects();
  },
  onObjectsChange: (pane) => {
    if (!scripts.loaded && usesScripts(pane.settings.indicators)) {
      void loadScripts();
    }
    if (pane !== grid.activePane) {
      return;
    }
    refreshObjects();
    scheduleDataWindow();
  },
  onSelectionChange: (pane, ids) => {
    if (pane === grid.activePane) {
      objectTree.current?.select(ids);
    }
  },
  onPricePlus: (pane, price, x, y) => showPriceMenu(pane, price, x, y),
  onAlertMove: (id, price) => alerts.move(id, price),
  onTradeMove: (id, price) =>
    void paperClient.move(id, Number(price.toFixed(pricePrecision(price)))).catch((e: unknown) => {
      toast('Couldn’t move the order', e instanceof Error ? e.message : String(e));
      syncTradeLines();
    }),
  onViewChange: (pane, from, to) => {
    if (settings.syncTime) {
      for (const other of grid.panes) {
        if (other !== pane) {
          other.chart.showTimeRange(from, to);
        }
      }
    }
  },
  onCrosshair: (pane, time) => {
    if (pane === grid.activePane) {
      scheduleDataWindow();
    }
    if (!settings.syncCrosshair) {
      return;
    }
    for (const other of grid.panes) {
      if (other !== pane) {
        other.chart.setSyncedTime(time);
      }
    }
  },
  onShown: syncOptions,
  onReplayChange: (pane) => {
    syncOptions(pane);
    if (pane === active()) {
      press($('#replay-btn'), pane.replaying);
    }
  },
  alertLines: (symbol) => alerts.lines(symbol),
  alertBells: (symbol) => alerts.bells(symbol),
  onAlertBell: (drawingId) => alerts.editBell(drawingId),
  onAlertOpen: (id) => void alerts.edit(id),
  onAlertDelete: (id) => alerts.remove(id),
  onDrawingEdit: (pane, id) => editDrawing(pane, id),
  connectStocks: () => openKeys(),
  searchSymbol: (query) => search.open(selectSymbol, query),
  closePane: (pane) => void grid.close(pane),
  maximizePane: (pane) => grid.toggleMaximized(pane),
  onStrategy: (pane, open) => {
    const strategy = pane.strategyReport();
    if (!strategy) {
      return;
    }
    const name = `${strategy.name} · ${parseSymbol(pane.symbol).ticker} · ${pane.settings.interval}`;
    if (!open) {
      return strategyReport.current?.update(name, strategy.report);
    }
    void strategyReport.use((d) =>
      d.open(name, strategy.report, {
        price: (p) => formatPrice(p, pricePrecision(p)),
        time: (t) => pane.describeTime(t),
        month: (t) => pane.monthOf(t),
      }, { feed, chart: pane.request(), context: pane.context(), strategy: strategy.runner }),
    );
  },
  toast,
};

window.addEventListener('online', () => grid.panes.forEach((p) => p.retryNow()));

feed.onSourceChange(() => {
  for (const p of grid.panes) {
    const { market } = parseSymbol(p.symbol);
    if (market === 'crypto' || market === 'spread') {
      chartData.forget(p.symbol);
      void p.load();
    }
  }
  renderStatus();
});

function applySharedOptions(pane: Pane) {
  pane.chart.setLook(settings.theme, settings.look);
  pane.chart.setMagnet(settings.magnet);
  pane.chart.setTouchOffset(settings.touchOffset);
  pane.setCountdown(settings.countdown);
  pane.setEventsShown(settings.events);
  pane.setLiquidationsShown(settings.liquidations);
  pane.setOrderBookShown(settings.orderBook);
  pane.chart.setDrawingDefaults(settings.drawingStyles);
  pane.chart.setDrawingsVisible(!settings.drawingsHidden);
  pane.chart.setVolumeVisible(settings.volume);
  pane.setTimeZone(settings.timeZone);
}

const grid = new PaneGrid({
  settings,
  host,
  phone,
  persist,
  prepare: applySharedOptions,
  onActivate: () => {
    renderToolbar();
    refreshObjects();
    scheduleDataWindow();
    paperPanel.current?.symbolChanged();
    ladder.current?.update();
    portfolioPanel.current?.symbolChanged();
    infoPanel.current?.update();
  },
  selectSymbol: (symbol) => selectSymbol(symbol),
  loadFailed: () => loadFailed(),
});

const WARM_UP_DELAY_MS = 1500;
const WARM_UP_RETRY_MS = 15_000;
const WARM_UP_TRIES = 20;
const SAVE_CHARTS_MS = 10_000;
let warmUpTimer: ReturnType<typeof setTimeout> | undefined;
let warmUpRun = 0;

// Prefetched in the background so switching to these charts paints at once. They go two at a time: a browser opens
// only six connections to a site, and a chart opened meanwhile must not queue behind a whole watchlist.
function scheduleWarmUp() {
  clearTimeout(warmUpTimer);
  const run = ++warmUpRun;
  warmUpTimer = setTimeout(async () => {
    const pane = active();
    const stocksDown = (await stocks.problem().catch(() => null)) !== null;
    const servable = (s: string) => !stocksDown || (parseSymbol(s).market !== 'us' && !indexEtf(s));
    const span = (iv: Interval) => Math.abs(Math.log(intervalMs(iv) / intervalMs(pane.settings.interval)));
    const nearest = [...settings.favoriteIntervals].sort((a, b) => span(a) - span(b));
    const intervals = servable(pane.symbol) ? nearest.map((iv) => [pane.symbol, iv] as const) : [];
    const symbols = [...new Set(settings.watchlists.flatMap((l) => l.symbols))].filter(servable);
    // The chart's own timeframes first: a long watchlist can use up what the server allows for background loading.
    const queue = [...intervals, ...symbols.map((s) => [s, pane.settings.interval] as const)];
    const worker = async () => {
      let tries = 0;
      for (let next = queue.shift(); next && run === warmUpRun; next = queue.shift()) {
        if (await pane.prefetch(...next)) {
          tries = 0;
        } else if (++tries <= WARM_UP_TRIES) {
          queue.unshift(next);
          await new Promise((resolve) => setTimeout(resolve, WARM_UP_RETRY_MS));
        }
      }
    };
    void Promise.all([worker(), worker()]);
  }, WARM_UP_DELAY_MS);
}

function applyWorkingSet(source: SavedLayout, layoutId: string | null) {
  settings.currentLayout = layoutId;
  settings.layout = source.layout;
  settings.splits = source.splits && [...source.splits];
  settings.activePane = source.activePane;
  settings.syncSymbol = source.syncSymbol;
  settings.syncCrosshair = source.syncCrosshair;
  settings.syncInterval = source.syncInterval;
  settings.syncTime = source.syncTime;
  settings.panes = structuredClone(source.panes);
  grid.rebuild();
}

function openLayout(target: SavedLayout) {
  if (target.id === settings.currentLayout) {
    return;
  }
  persist();
  const previous = currentLayout();
  const unsaved: SavedLayout | null = previous ? null : { ...target, id: '', name: '' };
  if (unsaved) {
    captureLayout(unsaved);
  }
  applyWorkingSet(target, target.id);
  if (!unsaved) {
    return;
  }
  undoToast(`Opened ${target.name}`, () => {
    if (settings.currentLayout === target.id) {
      applyWorkingSet(unsaved, null);
    }
  });
}

async function saveLayoutAs() {
  const name = await promptDialog(promptEl, 'Save layout as', currentLayout() ? `${currentLayout()!.name} copy` : 'My layout');
  if (!name) {
    return;
  }
  const layout: SavedLayout = { id: newId(), name, updated: 0, layout: '1', splits: null, activePane: 0, syncSymbol: false, syncCrosshair: true, syncInterval: false, syncTime: false, panes: [] };
  captureLayout(layout);
  savedLayouts = [...savedLayouts, layout];
  settings.currentLayout = layout.id;
  persist();
  toast(`Saved layout ${name}`, 'Changes save to it automatically while it is open.');
}

async function renameLayout(target: SavedLayout) {
  const name = await promptDialog(promptEl, 'Rename layout', target.name);
  if (!name) {
    return;
  }
  target.name = name;
  persist();
}

function deleteLayout(target: SavedLayout) {
  const at = savedLayouts.indexOf(target);
  savedLayouts = savedLayouts.filter((l) => l !== target);
  if (settings.currentLayout === target.id) {
    settings.currentLayout = null;
  }
  saveLayouts(savedLayouts);
  persist();
  undoToast(`Deleted layout ${target.name}`, () => {
    if (savedLayouts.includes(target)) {
      return;
    }
    savedLayouts = [...savedLayouts];
    savedLayouts.splice(Math.min(at, savedLayouts.length), 0, target);
    saveLayouts(savedLayouts);
  });
}

const LAYOUT_ROWS: [string, Layout[]][] = [
  ['1 to 3', ['1', '2v', '2h', '3', '3r', '3t', '3b', '3v', '3h']],
  ['4 to 9', ['4', '5', '6', '7', '8', '9']],
  ['10 to 16', ['10', '11', '12', '13', '14', '15', '16']],
];

function renderStatus() {
  const pane = active();
  const s = pane.status;
  const el = $('#status');
  const idle = s === 'open' && !!pane.sessions && marketState(pane.sessions, Date.now()).phase === 'closed';
  const note = feed.sourceNote(pane.symbol);
  el.className = `status ${s}${idle ? ' idle' : ''}`;
  el.title = idle
    ? 'Connected. Prices update when trading resumes.'
    : note
      ? settings.cryptoSource === 'okx'
        ? `Prices come ${note}, as chosen in Chart settings.`
        : `The usual source is unreachable, so prices come ${note}, until it answers again.`
      : 'Live data connection';
  el.querySelector('span')!.textContent = idle
    ? 'Connected'
    : s === 'open'
      ? note
        ? `Live ${note}`
        : 'Live'
      : s === 'connecting'
        ? 'Connecting'
        : s === 'unavailable'
          ? 'No data'
          : 'Offline';
}

const MARKET_LABELS = { open: 'Open', pre: 'Pre-market', post: 'After hours', closed: 'Closed' } as const;

let marketTicker: Ticker | null = null;
let titleClose = NaN;

function renderTitle() {
  const pane = active();
  if (!pane || !Number.isFinite(titleClose)) {
    return;
  }
  const { price, changePct: pct } = headline(titleClose, marketTicker?.symbol === pane.symbol ? marketTicker : null);
  const change = Number.isFinite(pct) ? ` ${pct >= 0 ? '▲' : '▼'} ${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%` : '';
  document.title = `${parseSymbol(pane.symbol).ticker} ${formatPrice(price, pricePrecision(price))}${change} · tickr`;
}
let marketTickerSymbol = '';
let unwatchMarketTicker = () => {};

function watchMarketTicker(symbol: string) {
  if (symbol === marketTickerSymbol) {
    return;
  }
  unwatchMarketTicker();
  marketTicker = null;
  marketTickerSymbol = symbol;
  unwatchMarketTicker = symbol
    ? feed.subscribeTickers([symbol], (t) => {
        if (t.symbol !== marketTickerSymbol) {
          return;
        }
        marketTicker = t;
        renderMarket();
        renderTitle();
      })
    : () => {};
}

function renderMarket() {
  renderStatus();
  const el = $('#market');
  const sessions = active()?.sessions;
  el.hidden = !sessions;
  watchMarketTicker(active()?.symbol ?? '');
  if (!sessions) {
    return;
  }
  const now = Date.now();
  const { phase, changesAt, nextOpen, holiday } = marketState(sessions, now);
  const label = holiday ? 'Holiday' : MARKET_LABELS[phase];
  const until = (t: number | null) => (t === null ? '' : formatDuration(Math.max(0, t - now)));
  const detail =
    phase === 'open' ? `closes in ${until(changesAt)}` : nextOpen !== null ? `opens in ${until(nextOpen)}` : '';
  el.className = `market ${phase}${holiday ? ' holiday' : ''}`;
  el.querySelector('span')!.textContent = detail ? `${label} · ${detail}` : label;
  el.title =
    phase === 'pre' || phase === 'post'
      ? `Extended hours trading. ${phase === 'pre' ? 'Regular session opens' : 'Extended hours end'} in ${until(changesAt)}.`
      : `US market ${phase === 'open' ? 'open' : holiday ? 'closed for a holiday' : 'closed'}`;
  const ext = marketTicker ? extendedQuote(sessions, marketTicker, now) : null;
  const extEl = el.querySelector<HTMLElement>('.ext')!;
  extEl.hidden = !ext;
  if (!ext) {
    return;
  }
  const sign = ext.change >= 0 ? '+' : '';
  extEl.firstElementChild!.textContent = `${ext.label}${ext.delayed ? ' (15 min)' : ''} ${formatPrice(ext.price, pricePrecision(ext.price))}`;
  const pct = extEl.querySelector('b')!;
  pct.textContent = `${sign}${ext.changePct.toFixed(2)}%`;
  pct.className = ext.change >= 0 ? 'up' : 'down';
  extEl.title = `${ext.label}: ${sign}${formatPrice(ext.change, pricePrecision(ext.price))} (${sign}${ext.changePct.toFixed(2)}%) from the ${
    ext.label === 'Pre-market' ? 'previous' : 'regular'
  } close${ext.delayed ? '. IEX had no trade, so this is the full market 15 minutes ago' : ''}`;
}
setInterval(() => {
  renderMarket();
  for (const p of grid.panes) {
    p.renderMarketNote();
  }
  watchlist.renderHoliday();
}, 30_000);

function renderUndo() {
  $<HTMLButtonElement>('#undo').disabled = !active().canUndo;
  $<HTMLButtonElement>('#clear-drawings').disabled = active().chart.removableDrawings() === 0;
  $<HTMLButtonElement>('#redo').disabled = !active().canRedo;
}

function renderToolbar() {
  const pane = active();
  $('#symbol-label').textContent = indexInfo(pane.symbol)?.alias ?? parseSymbol(pane.symbol).ticker;
  renderIntervals();
  chartTypeEl.value = pane.settings.chartType;
  renderStatus();
  renderMarket();
  renderUndo();
  drawingTools.render(pane.chart.activeTool);
  press($('#replay-btn'), pane.replaying);
  watchlist.setActive(pane.symbol);
  const last = pane.chart.lastCandle();
  if (last) {
    host.onTitle(pane, last);
  }
}

function selectSymbol(symbol: string) {
  if (settings.syncSymbol) {
    for (const pane of grid.panes) {
      pane.setSymbol(symbol);
    }
  } else {
    active().setSymbol(symbol);
  }
}

const INTERVAL_PRESETS: [string, Interval[]][] = [
  ['Trades', ['10T', '100T', '1000T']],
  ['Seconds', ['1s', '5s', '10s', '15s', '30s']],
  ['Minutes', ['1m', '3m', '5m', '10m', '15m', '30m', '45m']],
  ['Hours', ['1h', '2h', '3h', '4h', '6h', '8h', '12h']],
  ['Days', ['1d', '2d', '3d', '1w', '2w', '1M', '3M', '6M', '12M']],
];
const intervalsEl = $('#intervals');
const byDuration = (a: Interval, b: Interval) => intervalMs(a) - intervalMs(b);

function setPaneInterval(pane: Pane, interval: Interval) {
  for (const p of settings.syncInterval ? grid.panes : [pane]) {
    if (p.settings.interval !== interval) {
      p.setInterval(interval);
    }
  }
  renderIntervals();
}

function renderIntervals() {
  const pane = active();
  const current = pane?.settings.interval;
  const shown = [...new Set([...settings.favoriteIntervals, ...(current ? [current] : [])])].sort(byDuration);
  intervalsEl.replaceChildren(
    ...shown.map((iv) => {
      const b = document.createElement('button');
      b.textContent = intervalLabel(iv);
      b.title = intervalName(iv);
      b.dataset.interval = iv;
      b.disabled = !!pane && feed.supportsInterval?.(pane.symbol, iv) === false;
      press(b, iv === current);
      return b;
    }),
  );
  $('#interval-label').textContent = current ? intervalLabel(current) : '';
}

function favoriteItem(interval: Interval): MenuItem {
  const favorite = settings.favoriteIntervals.includes(interval);
  return {
    label: `${favorite ? 'Remove' : 'Add'} ${intervalLabel(interval)} ${favorite ? 'from' : 'to'} toolbar`,
    action: () => {
      settings.favoriteIntervals = favorite
        ? settings.favoriteIntervals.filter((iv) => iv !== interval)
        : [...settings.favoriteIntervals, interval];
      persist();
      renderIntervals();
    },
  };
}

intervalsEl.addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-interval]');
  if (button) {
    setPaneInterval(active(), button.dataset.interval!);
  }
});
intervalsEl.addEventListener('pointerover', (e) => {
  const interval = (e.target as HTMLElement).closest<HTMLElement>('[data-interval]')?.dataset.interval;
  const pane = active();
  if (interval && e.pointerType !== 'touch') {
    void pane.prefetch(pane.settings.symbol, interval as Interval);
  }
});
intervalsEl.addEventListener('contextmenu', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-interval]');
  if (!button) {
    return;
  }
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, [favoriteItem(button.dataset.interval!)]);
});

openOnPress($('#interval-btn'), (button) => {
  const r = button.getBoundingClientRect();
  const pane = active();
  showContextMenu(r.left, r.bottom + 4, [
    ...INTERVAL_PRESETS.map(
      ([caption, list]): MenuItem => ({
        caption,
        choices: list.map((iv) => ({
          value: iv,
          label: intervalLabel(iv),
          title: intervalName(iv),
          disabled: !feed.supportsInterval?.(pane.symbol, iv),
        })),
        selected: pane.settings.interval,
        closes: true,
        pick: (iv) => setPaneInterval(pane, iv),
      }),
    ),
    'separator',
    { label: 'Custom interval…', hint: 'Type a number', action: () => void askInterval('') },
    ...(phone.matches ? [] : [favoriteItem(pane.settings.interval)]),
  ]);
});

async function goToDate() {
  const pane = active();
  const text = await promptDialog(promptEl, 'Go to date, e.g. 2026-03-14 or 2026-03-14 15:30', '', 'Go');
  if (!text) {
    return;
  }
  const t = parseMoment(text);
  if (t === null) {
    toast(`"${text}" isn't a date`, 'Try 2026-03-14, or 2026-03-14 15:30 for a time of day.');
    return;
  }
  const reached = await pane.goToTime(Math.min(t, Date.now()));
  const first = pane.chart.firstCandle();
  if (reached !== 'shown' && first) {
    const from = dateText(first.time, 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const why = { short: 'There is no data before that.', far: 'Pick a longer interval to go further back.', failed: 'Older bars didn’t load. Try again in a moment.' };
    toast(reached === 'short' ? `This chart starts on ${from}` : `Loaded back to ${from}`, why[reached]);
  }
}

async function askInterval(initial: string) {
  const pane = active();
  const answer = promptDialog(promptEl, 'Interval, e.g. 7m, 90s, 2h, 3D, 100T', initial, 'Apply');
  promptEl.querySelector('input')!.setSelectionRange(initial.length, initial.length);
  const text = await answer;
  if (!text) {
    return;
  }
  const interval = parseInterval(text);
  if (interval) {
    setPaneInterval(pane, interval);
  } else if (/[a-z]{2}/i.test(text)) {
    search.open(selectSymbol, text.toUpperCase());
  } else {
    toast(`"${text}" isn't an interval`, 'Try 5, 45m, 90s, 4h, 1D, 2W or 3M.');
  }
}

async function askBoxSize(pane: Pane) {
  const current = pane.settings.renkoBox;
  const text = await promptDialog(promptEl, 'Box size, or ATR to size it by the 14-bar ATR', String(current ?? 'ATR'), 'Apply');
  if (text === null) {
    return;
  }
  const box = Number(text.replace(',', '.'));
  if (text.toLowerCase() === 'atr') {
    pane.setRenkoBox(null);
  } else if (Number.isFinite(box) && box > 0) {
    pane.setRenkoBox(box);
  } else {
    toast(`"${text}" isn't a box size`, 'Use a positive price step, like 50 or 0.5.');
  }
}

const chartTypeEl = $<HTMLSelectElement>('#chart-type');
chartTypeEl.addEventListener('change', () => active().setChartType(chartTypeEl.value as ChartType));

function snapshot(target: 'download' | 'clipboard') {
  active()
    .snapshot(target)
    .then(() => {
      if (target === 'clipboard') {
        toast('Chart image copied', 'Paste it anywhere.');
      }
    })
    .catch((e: unknown) => toast("Couldn't take a snapshot", e instanceof Error ? e.message : String(e)));
}

const exportItems = (): MenuItem[] => [
  { label: 'Download chart image', hint: 'Alt+S', action: () => snapshot('download') },
  { label: 'Copy chart image', action: () => snapshot('clipboard') },
  { label: 'Export chart data (CSV)', action: () => active().exportCsv() },
  'separator',
  { label: 'Back up everything…', action: () => void backUp() },
  { label: 'Restore from backup…', action: () => pickBackup() },
];

const backups = () => import('./backup');

async function backUp() {
  const loaded = await backups().catch(loadFailed);
  if (!loaded) {
    return;
  }
  const { backupFileName, createBackup } = loaded;
  try {
    const backup = createBackup(localStorage, alerts.serverAlerts, Date.now(), paperClient.account, alerts.watchlistAlerts, alerts.portfolioAlert, alerts.newsAlert);
    download(backupFileName(), new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  } catch {
    toast('Couldn’t back up', 'The browser’s storage isn’t available.');
  }
}

function pickBackup() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    void file
      .text()
      .then(async (text) => restore((await backups()).parseBackup(text), true))
      .catch((e: unknown) => toast('Couldn’t restore', e instanceof Error ? e.message : String(e)));
  });
  input.click();
}

async function restore(backup: Backup, undoable: boolean) {
  const { applyBackup, createBackup } = await backups();
  try {
    applyBackup(localStorage, backup, undoable ? createBackup(localStorage, alerts.serverAlerts, Date.now(), paperClient.account, alerts.watchlistAlerts, alerts.portfolioAlert, alerts.newsAlert) : null);
  } catch {
    toast('Couldn’t restore', 'The browser’s storage isn’t available or is full.');
    return;
  }
  location.reload();
}

function finishRestore() {
  let pending = null;
  try {
    pending = takePendingRestore(localStorage);
  } catch {
    return;
  }
  if (!pending) {
    return;
  }
  if (pending.trades) {
    void tradeBook.restore(pending.trades, pending.portfolios);
  }
  const alertsMissed = pending.alerts !== undefined && !alerts.restore(pending.alerts);
  if (pending.listAlerts) {
    alerts.restoreLists(pending.listAlerts).catch((e: unknown) => toast('Couldn’t restore watchlist alerts', e instanceof Error ? e.message : ''));
  }
  if (pending.portfolioAlert !== undefined) {
    alerts.restorePortfolioAlert(pending.portfolioAlert).catch((e: unknown) => toast('Couldn’t restore the portfolio alert', e instanceof Error ? e.message : ''));
  }
  if (pending.newsAlert !== undefined) {
    alerts.restoreNewsAlert(pending.newsAlert).catch((e: unknown) => toast('Couldn’t restore the earnings and news alert', e instanceof Error ? e.message : ''));
  }
  const paperMissed = pending.paper !== undefined && !paperClient.available;
  if (alertsMissed || paperMissed) {
    const missed = [alertsMissed && 'alerts', paperMissed && 'paper trading'].filter(Boolean).join(' and ');
    toast(`Couldn’t restore your ${missed}`, 'tickr’s server couldn’t be reached. Restore the backup again once it’s back.');
  }
  if (pending.paper && paperClient.available) {
    void paperClient.restore(pending.paper).catch((e: unknown) => toast('Couldn’t restore paper trading', e instanceof Error ? e.message : String(e)));
  }
  const when = pending.created ? new Date(pending.created).toLocaleString() : 'the backup';
  const title = `Restored from ${when}`;
  if (!pending.undoable) {
    return toast(title, '');
  }
  undoToast(title, () => void undoRestore().catch(loadFailed));
}

async function undoRestore() {
  const { undoBackup } = await backups();
  try {
    const previous = undoBackup(localStorage);
    if (previous) {
      await restore(previous, false);
    }
  } catch {
    toast('Couldn’t undo', 'The browser’s storage isn’t available.');
  }
}

async function saveToDevices() {
  await settingsSync.save();
  toast('Saved', 'Your other devices get these changes.');
}

openOnPress($('#snapshot-btn'), (button) => {
  const r = button.getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 4, exportItems());
});

openOnPress($('#layout-btn'), (button) => {
  const r = button.getBoundingClientRect();
  const open = currentLayout();
  showContextMenu(r.left, r.bottom + 4, [
    ...savedLayouts.map((l) => ({ label: l.name, checked: l.id === settings.currentLayout, action: () => openLayout(l) })),
    { label: 'Save layout as…', action: () => void saveLayoutAs() },
    ...(open
      ? [
          { label: `Rename ${open.name}…`, action: () => void renameLayout(open) },
          { label: `Delete ${open.name}`, danger: true, action: () => deleteLayout(open) },
        ]
      : []),
    ...(settingsSync.available
      ? [
          'separator' as const,
          { label: 'Auto-save', checked: settingsSync.autosave, action: () => settingsSync.setAutosave(!settingsSync.autosave) },
          { label: 'Save', hint: 'Ctrl+S', disabled: settingsSync.autosave, action: () => void saveToDevices() },
        ]
      : []),
    'separator',
    ...LAYOUT_ROWS.map(
      ([caption, list]): MenuItem => ({
        caption,
        choices: list.map((layout) => ({ value: layout, icon: layoutIcon(layout), title: LAYOUTS[layout].label })),
        selected: settings.layout,
        closes: true,
        pick: (layout) => grid.setLayout(layout as Layout),
      }),
    ),
    'separator',
    {
      label: 'Sync symbol across charts',
      checked: settings.syncSymbol,
      action: () => {
        settings.syncSymbol = !settings.syncSymbol;
        persist();
        if (settings.syncSymbol) {
          for (const p of grid.panes) {
            if (p.symbol !== active().symbol) {
              p.setSymbol(active().symbol);
            }
          }
        }
      },
    },
    {
      label: 'Sync crosshair across charts',
      checked: settings.syncCrosshair,
      action: () => {
        settings.syncCrosshair = !settings.syncCrosshair;
        persist();
        for (const p of grid.panes) {
          p.chart.setSyncedTime(null);
        }
      },
    },
    {
      label: 'Sync interval across charts',
      checked: settings.syncInterval,
      action: () => {
        settings.syncInterval = !settings.syncInterval;
        persist();
        if (settings.syncInterval) {
          setPaneInterval(active(), active().settings.interval);
        }
      },
    },
    {
      label: 'Sync date range across charts',
      checked: settings.syncTime,
      action: () => {
        settings.syncTime = !settings.syncTime;
        persist();
        if (settings.syncTime) {
          active().chart.reportView();
        }
      },
    },
  ]);
});

let templates = loadTemplates();

async function saveTemplate() {
  const list = active().settings.indicators;
  if (list.length === 0) {
    return;
  }
  const suggested = list.map((i) => indicatorName(active(), i.uid)).join(' + ');
  const name = await promptDialog(promptEl, 'Save indicators as template', suggested);
  if (!name) {
    return;
  }
  templates = [...templates, { id: newId(), name, indicators: structuredClone(list) }];
  saveTemplates(templates);
}

function applyTemplate(template: IndicatorTemplate) {
  const pane = active();
  const before = pane.settings.indicators;
  pane.setIndicators(withNewIds(template.indicators, newId));
  undoToast(`Applied ${template.name}`, () => {
    if (grid.panes.includes(pane)) {
      pane.setIndicators(before);
    }
  });
}

function deleteTemplate(template: IndicatorTemplate) {
  const at = templates.indexOf(template);
  templates = templates.filter((t) => t !== template);
  saveTemplates(templates);
  undoToast(`Deleted template ${template.name}`, () => {
    if (templates.includes(template)) {
      return;
    }
    templates = [...templates];
    templates.splice(Math.min(at, templates.length), 0, template);
    saveTemplates(templates);
  });
}

const scripts = new ScriptLibrary();
const scriptEditor = lazy(async () => {
  const { ScriptEditor } = await import('./ui/scriptEditor');
  return new ScriptEditor($<HTMLDialogElement>('#script-editor'), scripts, {
    onSaved: (script, addToChart) => {
      const def = indicatorById(scriptIndicatorId(script.id));
      if (addToChart && def) {
        active().setIndicators(withInstance(active().settings.indicators, { uid: newId(), id: def.id, params: defaultParams(def) }));
      }
      rebuildScriptIndicators();
      indicators.current?.refresh();
    },
    onDelete: (script) => deleteScript(script),
  });
}, loadFailed);

function rebuildScriptIndicators() {
  for (const p of grid.panes) {
    p.setIndicators(p.settings.indicators);
  }
}

const usesScripts = (list: IndicatorInstance[]) => list.some((i) => i.id.startsWith('script:'));
let scriptsLoading: Promise<void> | null = null;

function loadScripts() {
  const shown = new Set(grid.panes.flatMap((p) => p.settings.indicators.map((i) => i.id)).filter((id) => id.startsWith('script:')));
  return (scriptsLoading ??= scripts
    .ensure(shown)
    .then(() => {
      rebuildScriptIndicators();
      void scripts.all.then(() => {
        if (grid.panes.some((p) => p.settings.indicators.some((i) => i.id.startsWith('script:') && !scripts.early.has(i.id)))) {
          rebuildScriptIndicators();
        }
        indicators.current?.refresh();
      });
    })
    .catch(() => {
      scriptsLoading = null;
      loadFailed();
    }));
}

function openIndicators(on?: string) {
  void loadScripts();
  void indicators.use((d) => d.open(on));
}

function deleteScript(script: UserScript) {
  const id = scriptIndicatorId(script.id);
  const before = grid.panes.map((p) => [p, p.settings.indicators] as const);
  scripts.remove(script.id);
  for (const p of grid.panes) {
    p.setIndicators(p.settings.indicators.filter((i) => i.id !== id));
  }
  indicators.current?.refresh();
  undoToast(`Deleted script ${script.name}`, () =>
    void scripts.restore(script).then(() => {
      for (const [p, list] of before) {
        if (grid.panes.includes(p)) {
          p.setIndicators(list);
        }
      }
      indicators.current?.refresh();
    }),
  );
}

const indicators = lazy(async () => {
  const { IndicatorDialog } = await import('./ui/indicatorDialog');
  return new IndicatorDialog($<HTMLDialogElement>('#indicators'), {
    get: () => active().settings.indicators,
    set: (list) => active().setIndicators(list),
    scripts: {
      list: () =>
        scripts.scripts.map((s) => ({
          id: s.id,
          indicatorId: scriptIndicatorId(s.id),
          name: s.name,
          broken: !!scripts.errorsOf(s.id),
          library: scripts.isLibrary(s.id),
        })),
      loaded: () => scripts.loaded,
    create: () => void scriptEditor.use((e) => e.open()),
      edit: (id) => {
        const script = scripts.get(id);
        if (script) {
          void scriptEditor.use((e) => e.open(script));
        }
      },
      copy: (indicatorId) => {
        const def = indicatorById(indicatorId);
        const source = scripts.sourceOf(indicatorId.slice('script:'.length));
        if (!def || source === undefined) {
          return;
        }
        void scripts.save({ name: `${def.name} (my copy)`, source }).then((script) => {
          indicators.current?.refresh();
          void scriptEditor.use((e) => e.open(script));
        });
      },
    },
    templates: { list: () => templates, save: saveTemplate, apply: applyTemplate, remove: deleteTemplate },
    volume: {
      get: () => settings.volume,
      set: (on) => {
        settings.volume = on;
        persist();
        for (const p of grid.panes) {
          p.chart.setVolumeVisible(on);
        }
      },
    },
  });
}, loadFailed);
$('#ind-btn').addEventListener('click', () => openIndicators());
$('#compare-btn').addEventListener('click', () => search.open((id) => active().addComparison(id)));
$('#heatmap-btn').addEventListener('click', () => openHeatmap(marketOf(active().symbol)));
$('#replay-btn').addEventListener('click', () => active().toggleReplay());

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
}
let installPrompt: InstallPrompt | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e as InstallPrompt;
});
window.addEventListener('appinstalled', () => (installPrompt = null));

function installApp() {
  const prompt = installPrompt;
  installPrompt = null;
  void prompt?.prompt().catch(() => {});
}

const installItems = (): MenuItem[] => (installPrompt ? ['separator', { label: 'Install tickr app…', action: installApp }] : []);

openOnPress($('#more-btn'), (button) => {
  const r = button.getBoundingClientRect();
  const pane = active();
  showContextMenu(r.right, r.bottom + 4, [
    { label: 'Draw…', action: () => drawingTools.openSheet() },
    {
      label: `Chart type: ${chartTypeEl.selectedOptions[0]?.text ?? ''}`,
      submenu: () =>
        [...chartTypeEl.options].map((o) => ({
          label: o.text,
          checked: pane.settings.chartType === o.value,
          action: () => {
            pane.setChartType(o.value as ChartType);
            chartTypeEl.value = o.value;
          },
        })),
    },
    'separator',
    { label: 'Compare symbol…', action: () => $('#compare-btn').click() },
    { label: 'Bar replay', checked: pane.replaying, action: () => pane.toggleReplay() },
    { label: 'Export and backup', submenu: exportItems },
    'separator',
    { label: 'Dark theme', checked: settings.theme === 'dark', action: () => $('#theme-btn').click() },
    chartSettingsItem,
    ...installItems(),
  ]);
});

const indicatorSettings = lazy(async () => {
  const { IndicatorSettings } = await import('./ui/indicatorSettings');
  return new IndicatorSettings(
    $<HTMLDialogElement>('#ind-settings'),
    (inst) => active().setIndicators(active().settings.indicators.map((i) => (i.uid === inst.uid ? inst : i))),
    () => timeframesFor(intervalMs(active().settings.interval)),
    () => active().settings.indicators,
  );
}, loadFailed);

const isOverlay = (inst: IndicatorInstance) => !!indicatorById(inst.id)?.overlay;

function updateIndicator(pane: Pane, uid: string, change: (inst: IndicatorInstance) => IndicatorInstance) {
  pane.setIndicators(pane.settings.indicators.map((i) => (i.uid === uid ? change(i) : i)));
}

function moveIndicator(pane: Pane, uid: string, by: number) {
  const list = pane.settings.indicators;
  const inst = list.find((i) => i.uid === uid);
  if (!inst) {
    return;
  }
  const kind = isOverlay(inst);
  const peers = list.filter((i) => isOverlay(i) === kind);
  const at = peers.indexOf(inst);
  const to = Math.max(0, Math.min(peers.length - 1, at + by));
  if (to === at) {
    return;
  }
  peers.splice(at, 1);
  peers.splice(to, 0, inst);
  let next = 0;
  pane.setIndicators(list.map((i) => (isOverlay(i) === kind ? peers[next++] : i)));
}

function reorderIndicators(pane: Pane, uids: string[]) {
  const list = pane.settings.indicators;
  const byUid = new Map(list.map((i) => [i.uid, i]));
  const order = uids.flatMap((uid) => byUid.get(uid) ?? []);
  if (order.length !== list.length || order.every((i, k) => i === list[k])) {
    return;
  }
  pane.setIndicators(order);
}

function removeIndicators(pane: Pane, uids: string[]) {
  const before = pane.settings.indicators;
  const after = keepSourced(before.filter((i) => !uids.includes(i.uid)));
  const removed = before.filter((i) => !after.includes(i));
  if (removed.length === 0) {
    return;
  }
  const gone = new Set(removed.map((i) => i.uid));
  const title = removed.length === 1 ? `Removed ${indicatorName(pane, removed[0].uid)}` : `Removed ${removed.length} indicators`;
  pane.setIndicators(after);
  undoToast(title, () => {
    if (!grid.panes.includes(pane)) {
      return;
    }
    const current = pane.settings.indicators;
    const kept = new Set(current.map((i) => i.uid));
    const restored = before.filter((i) => kept.has(i.uid) || gone.has(i.uid)).map((i) => current.find((c) => c.uid === i.uid) ?? i);
    const added = current.filter((i) => !before.some((b) => b.uid === i.uid));
    pane.setIndicators([...restored, ...added]);
  });
}

function removeComparison(pane: Pane, id: string) {
  pane.removeComparison(id);
  undoToast(`Removed ${parseSymbol(id).ticker} comparison`, () => {
    if (grid.panes.includes(pane)) {
      pane.addComparison(id);
    }
  });
}

function clearDrawings(pane: Pane) {
  const count = pane.chart.removableDrawings();
  if (count === 0) {
    return;
  }
  const locked = pane.chart.drawingCount() - count;
  pane.chart.clearDrawings();
  undoToast(`Removed ${count} drawing${count === 1 ? '' : 's'}${locked ? `, kept ${locked} locked` : ''}`, () => {
    if (grid.panes.includes(pane) && pane.chart.removableDrawings() === 0) {
      pane.chart.undo();
    }
  });
}

function indicatorName(pane: Pane, uid: string) {
  const list = pane.settings.indicators;
  const inst = list.find((i) => i.uid === uid);
  return inst ? instanceLabel(list, inst) : 'indicator';
}

function indicatorMenu(pane: Pane, uid: string): MenuItem[] {
  const list = pane.settings.indicators;
  const inst = list.find((i) => i.uid === uid);
  const def = inst && indicatorById(inst.id);
  if (!inst || !def) {
    return [];
  }
  const peers = list.filter((i) => isOverlay(i) === def.overlay);
  const first = peers[0]?.uid === uid;
  const last = peers[peers.length - 1]?.uid === uid;
  return [
    { label: 'Settings…', action: () => void indicatorSettings.use((d) => d.open(inst)) },
    { label: inst.hidden ? 'Show' : 'Hide', action: () => updateIndicator(pane, uid, (i) => ({ ...i, hidden: !i.hidden })) },
    framesFor(pane, inst.frames, 'Indicator', (frames) => updateIndicator(pane, uid, (i) => ({ ...i, frames }))),
    ...(linesOf(inst).length ? [{ label: 'Add indicator on this…', action: () => openIndicators(uid) }] : []),
    { label: 'Duplicate', action: () => pane.setIndicators(withInstance(list, { ...structuredClone(inst), uid: newId() })) },
    ...(def.overlay
      ? [
          {
            label: 'Visual order',
            disabled: first && last,
            submenu: (): MenuItem[] => [
              { label: 'Bring to front', disabled: last, action: () => moveIndicator(pane, uid, Infinity) },
              { label: 'Bring forward', disabled: last, action: () => moveIndicator(pane, uid, 1) },
              { label: 'Send backward', disabled: first, action: () => moveIndicator(pane, uid, -1) },
              { label: 'Send to back', disabled: first, action: () => moveIndicator(pane, uid, -Infinity) },
            ],
          },
        ]
      : [
          { label: 'Move pane up', disabled: first, action: () => moveIndicator(pane, uid, -1) },
          { label: 'Move pane down', disabled: last, action: () => moveIndicator(pane, uid, 1) },
        ]),
    {
      label: 'Reset to defaults',
      action: () =>
        updateIndicator(pane, uid, (i) => ({
          ...i,
          params: defaultParams(def),
          styles: undefined,
          levels: undefined,
          fills: undefined,
          hidden: false,
          frames: undefined,
          size: undefined,
          texts: undefined,
          sources: undefined,
        })),
    },
    ...studyAlertItems(pane, inst),
    'separator',
    { label: `Remove ${indicatorName(pane, uid)}`, danger: true, action: () => removeIndicators(pane, [uid]) },
  ];
}

const chartHours = (pane: Pane) => (pane.sessions ? (pane.settings.showExtendedHours ? 'extended' : 'regular') : undefined);

function studyDraft(pane: Pane, inst: IndicatorInstance): AlertStudy | null {
  const def = indicatorById(inst.id);
  if (!def || isTicks(pane.settings.interval) || (fromOutside(def) && !def.fundamental)) {
    return null;
  }
  const params = paramsOf(def, inst.params);
  const series = seriesOf(def, params).map((s) => s.label);
  if (series.length === 0) {
    return null;
  }
  const level = def.levels?.[def.levels.length - 1];
  const timeframe = inst.timeframe && intervalMs(inst.timeframe) > intervalMs(pane.settings.interval) ? inst.timeframe : null;
  return {
    id: def.id,
    params,
    ...(inst.texts ? { texts: inst.texts } : {}),
    label: def.label(params),
    series,
    subject: def.overlay ? -1 : 0,
    target: def.overlay ? 0 : -1,
    value: def.overlay || def.fundamental ? undefined : (level ?? 0),
    interval: timeframe ?? pane.settings.interval,
    hours: chartHours(pane),
    onClose: !def.fundamental,
  };
}

function studySource(pane: Pane, inst: IndicatorInstance): (AlertSource & { study: AlertStudy }) | null {
  if (inst.sources) {
    return null;
  }
  const draft = studyDraft(pane, inst);
  if (!draft || !inst.id.startsWith('script:')) {
    return draft && { study: draft };
  }
  const source = scripts.runnableSource(inst.id.slice('script:'.length));
  const signals = indicatorById(inst.id)?.alerts;
  if (!source || !signals?.length) {
    return null;
  }
  const study: AlertStudy = {
    ...draft,
    label: studyText(draft.label, 'Script'),
    series: draft.series.map((name) => studyText(name)),
    subject: signals[0].seriesIndex,
    target: -1,
    value: 0.5,
    script: hashScript(source),
  };
  return { study, signals: signals.map((s) => ({ ...s, title: studyText(s.title) })) };
}

function studyAlertItems(pane: Pane, inst: IndicatorInstance): MenuItem[] {
  if (inst.sources) {
    return [{ label: 'Alerts work only on indicators of price', disabled: true, action: () => {} }];
  }
  const source = studySource(pane, inst);
  return source ? [{ label: `Add alert on ${source.study.label}…`, action: () => void alerts.createStudy(pane.symbol, source) }] : [];
}

function alertChoices(symbol: string): AlertChoices {
  const pane = [active(), ...grid.panes].find((p) => p.symbol === symbol);
  if (!pane) {
    return { interval: '1d', sources: [] };
  }
  return {
    price: pane.chart.lastCandle()?.close,
    interval: pane.settings.interval,
    hours: chartHours(pane),
    sources: [
      ...pane.settings.indicators.flatMap((i) => studySource(pane, i) ?? []),
      ...pane.chart.listDrawings().flatMap((d) => alertTargets(d).map((target) => ({ line: lineFrom(pane, d, target) }))),
    ],
  };
}

function onIndicatorAction(pane: Pane, uid: string, action: LegendAction, x: number, y: number) {
  if (uid.startsWith('cmp:')) {
    const id = uid.slice(4);
    if (action === 'remove') {
      removeComparison(pane, id);
    } else if (action === 'toggle') {
      pane.toggleComparison(id);
    } else {
      showContextMenu(x, y, [
        resetViewItem(pane),
        'separator',
        { label: 'Remove comparison', danger: true, action: () => removeComparison(pane, id) },
      ]);
    }
    return;
  }
  const inst = pane.settings.indicators.find((i) => i.uid === uid);
  if (!inst) {
    return;
  }
  if (action === 'toggle') {
    updateIndicator(pane, uid, (i) => ({ ...i, hidden: !i.hidden }));
  } else if (action === 'settings') {
    void indicatorSettings.use((d) => d.open(inst));
  } else if (action === 'remove') {
    removeIndicators(pane, [uid]);
  } else {
    showContextMenu(x, y, [resetViewItem(pane), 'separator', ...indicatorMenu(pane, uid)]);
  }
}

function selectTool(tool: Tool) {
  if (!isPointer(tool) && tool !== 'zoom' && settings.drawingsHidden) {
    setDrawingsVisible(true);
  }
  const group = groupOf(tool);
  if (group && tool !== 'zoom' && settings.groupTools[group] !== tool) {
    settings.groupTools[group] = tool;
    persist();
  }
  active().chart.setTool(tool);
}

$('#market').addEventListener('click', () => {
  if (!phone.matches) {
    return;
  }
  const el = $('#market');
  toast(el.querySelector('span')!.textContent ?? 'US market', el.querySelector('.ext:not([hidden])')?.textContent?.trim() ?? el.title);
});

const magnetEl = $('#magnet');
function applyMagnet() {
  for (const p of grid.panes) {
    p.chart.setMagnet(settings.magnet);
  }
  press(magnetEl, settings.magnet);
}
magnetEl.addEventListener('click', () => {
  settings.magnet = !settings.magnet;
  persist();
  applyMagnet();
});
$('#clear-drawings').addEventListener('click', () => clearDrawings(active()));
$('#undo').addEventListener('click', () => active().chart.undo());
$('#redo').addEventListener('click', () => active().chart.redo());

function setDrawingsVisible(on: boolean) {
  settings.drawingsHidden = !on;
  persist();
  for (const p of grid.panes) {
    p.chart.setDrawingsVisible(on);
  }
  const toggle = $('#drawings-toggle');
  press(toggle, !on);
  toggle.title = on ? 'Hide all drawings' : 'Show all drawings';
  refreshObjects();
}
$('#drawings-toggle').addEventListener('click', () => setDrawingsVisible(settings.drawingsHidden));

function restyle(pane: Pane, id: string, patch: DrawingStyle) {
  const current = pane.chart.getDrawing(id);
  if (!current) {
    return;
  }
  pane.chart.updateDrawing(id, (d) => ({ ...d, style: { ...d.style, ...patch } }));
  rememberStyle(current.kind, patch);
}

function rememberStyle(kind: DrawingKind, patch: DrawingStyle) {
  settings.drawingStyles = { ...settings.drawingStyles, [kind]: { ...settings.drawingStyles[kind], ...patch } };
  persist();
  for (const p of grid.panes) {
    p.chart.setDrawingDefaults(settings.drawingStyles);
  }
}

function framesFor(pane: Pane, current: Frames | undefined, what: string, set: (frames: Frames | undefined) => void) {
  const { interval } = pane.settings;
  const apply = (frames: Frames | undefined) => {
    set(frames);
    if (!shownOn(frames, interval)) {
      toast(`${what} hidden on ${intervalLabel(interval)}`, 'The Chart tab’s Objects list still has it.');
    }
  };
  const custom = () =>
    void framesDialog.use(async ({ askFrames }) => {
      const answer = await askFrames(promptEl, interval, current);
      if (answer) {
        apply(answer.frames);
      }
    });
  return framesItem(interval, current, apply, custom);
}

const drawingFrames = (pane: Pane, ids: string[]) =>
  framesFor(pane, pane.chart.getDrawing(ids[0])?.frames, ids.length > 1 ? 'Drawings' : 'Drawing', (frames) =>
    pane.chart.updateDrawings(ids, (d) => ({ ...d, frames })),
  );

function drawingMenu(pane: Pane, d: Drawing): MenuItem[] {
  const { chart } = pane;
  const items: MenuItem[] = [];
  if (isNote(d) && !d.locked) {
    items.push({ label: 'Edit text…', action: () => chart.editText(d.id) });
  }
  if (isPosition(d)) {
    items.push(
      { label: 'Position size…', action: () => sizePosition(pane, d.id) },
      { label: `Flip to ${d.kind === 'long' ? 'short' : 'long'}`, action: () => chart.updateDrawing(d.id, (x) => (isPosition(x) ? flipPosition(x) : x)) },
      'separator',
    );
  }
  if ((drawingPrices(d).length || labelable(d.kind) || styleable(d.kind)) && !d.locked) {
    items.push({ label: 'Settings…', action: () => editDrawing(pane, d.id) });
  }
  items.push(
    { label: 'Clone', action: () => chart.cloneDrawing(d.id) },
    { label: d.locked ? 'Unlock' : 'Lock', action: () => chart.updateDrawing(d.id, (x) => ({ ...x, locked: !x.locked || undefined })) },
    drawingFrames(pane, [d.id]),
  );
  if (styleable(d.kind)) {
    const style = d.style ?? {};
    items.push('separator');
    if (d.kind !== 'fib' && d.kind !== 'fibext') {
      items.push({
        caption: 'Color',
        choices: DRAWING_COLORS.map((color) => ({ value: color, color })),
        selected: style.color,
        anyColor: true,
        pick: (color) => restyle(pane, d.id, { color }),
      });
    }
    items.push({
      caption: isNote(d) ? 'Size' : 'Width',
      choices: [1, 2, 3, 4].map((w) => ({ value: String(w), label: String(w) })),
      selected: style.width === undefined ? undefined : String(style.width),
      pick: (w) => restyle(pane, d.id, { width: Number(w) }),
    });
    if (!isNote(d)) {
      items.push({
        caption: 'Line',
        choices: [
          { value: 'solid', label: '—', title: 'Solid' },
          { value: 'dashed', label: '- -', title: 'Dashed' },
          { value: 'dotted', label: '···', title: 'Dotted' },
        ],
        selected: style.dash ?? 'solid',
        pick: (dash) => restyle(pane, d.id, { dash: dash as DashStyle }),
      });
    }
  }
  const targets = alertTargets(d);
  if (targets.length) {
    items.push('separator');
  }
  for (const target of targets) {
    const existing = alerts.alerts.find((a) => a.symbol === pane.symbol && a.line?.drawingId === d.id && a.line.part === target.part);
    const on = targets.length > 1 ? ` on ${target.label}` : '';
    items.push({
      label: existing ? `Edit alert${on}…` : `Add alert${on}…`,
      action: () => (existing ? void alerts.edit(existing.id) : void alerts.createLine(pane.symbol, lineFrom(pane, d, target))),
    });
  }
  items.push('separator', { label: 'Delete drawing', hint: d.locked ? 'Locked' : 'Del', danger: true, disabled: !!d.locked, action: () => chart.deleteDrawing(d.id) });
  return items;
}

function showPriceMenu(pane: Pane, at: number, x: number, y: number) {
  const { chart } = pane;
  const last = chart.lastCandle()?.close;
  const price = Number(at.toFixed(chart.pricePrecision));
  const text = formatPrice(price, chart.pricePrecision);
  const items: MenuItem[] = [
    { label: `Add alert at ${text}`, action: () => void createAlert(price) },
    { label: `Add horizontal line at ${text}`, action: () => chart.addHorizontalLine(price) },
  ];
  if (last !== undefined && price > 0 && !pane.replaying) {
    const order = (side: 'buy' | 'sell', type: 'limit' | 'stop'): MenuItem => ({
      label: `Paper ${side} ${type} at ${text}…`,
      action: () => {
        showTab('trade', 'paper');
        void paperPanel.use((p) => p.draft(side, type, price));
      },
    });
    items.push('separator', ...(price < last ? [order('buy', 'limit'), order('sell', 'stop')] : [order('sell', 'limit'), order('buy', 'stop')]));
  }
  items.push('separator', { label: `Copy price ${text}`, action: () => copyText(text.replace(/,/g, '')) });
  showContextMenu(x, y, items);
}

function lineFrom(pane: Pane, d: Drawing, target: AlertTarget): AlertLine {
  return {
    ...target.shape,
    log: pane.chart.scaleMode === 'log' || undefined,
    hours: pane.sessions ? (pane.settings.showExtendedHours === false ? 'regular' : 'extended') : undefined,
    daily: intervalMs(pane.settings.interval) >= 86_400_000 || undefined,
    drawingId: d.id,
    part: target.part,
    label: target.label,
  };
}

function applyFont() {
  const inter = settings.typeface === 'inter';
  document.documentElement.dataset.font = settings.typeface;
  setFontFamily(inter ? `'Inter Numeric', ${SYSTEM_FONTS}` : SYSTEM_FONTS);
  for (const p of grid.panes) {
    p.chart.refreshFonts();
  }
  // Canvases draw with whatever is loaded; once Inter arrives they're drawn again with it.
  if (inter) {
    void document.fonts?.load("11px 'Inter Numeric'").then(() => grid.panes.forEach((p) => p.chart.refreshFonts()), () => {});
  }
}

function applyTheme() {
  const root = document.documentElement;
  root.classList.add('theme-switch');
  root.dataset.theme = settings.theme;
  $<HTMLMetaElement>('[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
  requestAnimationFrame(() => root.classList.remove('theme-switch'));
  for (const p of grid.panes) {
    p.chart.setLook(settings.theme, settings.look);
  }
}
$('#theme-btn').addEventListener('click', () => {
  settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
  persist();
  applyTheme();
});

const symbolSearch = lazy(
  async () =>
    new (await import('./ui/symbolSearch')).SymbolSearch($<HTMLDialogElement>('#search'), {
      search: (q) => feed.searchAll(q),
      suggestions: () => {
        const current = settings.watchlists.filter((l) => l.id === settings.activeWatchlist);
        const lists = [...current, ...settings.watchlists.filter((l) => l.id !== settings.activeWatchlist)];
        const indices = INDICES.map((i) => symbolId(INDEX_EXCHANGE, i.ticker));
        return [...new Set([...lists.flatMap((l) => l.symbols), ...indices])].map((id) => {
          const index = indexInfo(id);
          return index ? indexSymbol(index) : { id, ...parseSymbol(id) };
        });
      },
      stocksProblem: () => stocks.problem(),
      onConnect: () => openKeys(),
      prefetch: (id) => active().prefetch(id),
    }),
  loadFailed,
);
let searchLoading = false;
const search = {
  get isOpen() {
    return searchLoading || !!symbolSearch.current?.isOpen;
  },
  open(onPick: (id: string) => void, initial?: string) {
    if (symbolSearch.current) {
      return symbolSearch.current.open(onPick, initial);
    }
    searchLoading = true;
    void symbolSearch.use((s) => s.open(onPick, initial)).finally(() => (searchLoading = false));
  },
};
$('.brand').title = `tickr ${__TICKR_VERSION__}`;
$('#symbol-btn').addEventListener('click', () => search.open(selectSymbol));

const connectStocks = lazy(async () => {
  const { ConnectStocksDialog } = await import('./ui/connectStocks');
  return new ConnectStocksDialog(
    $<HTMLDialogElement>('#connect-stocks'),
    {
      status: () => stocks.status(true),
      connect: (keyId, secret) => stocks.connect(keyId, secret),
      disconnect: () => stocks.disconnect(),
      onChanged: (connected) => {
        toast(connected ? 'US stocks connected' : 'Alpaca keys removed', connected ? 'Reloading with live stock data…' : 'Reloading…');
        setTimeout(() => location.reload(), 800);
      },
    },
  );
}, loadFailed);
const openKeys = () => void connectStocks.use((d) => d.open());

openOnPress($('#status'), (button) => {
  const r = button.getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 4, [
    { label: 'Alpaca keys…', action: openKeys },
    { label: 'Server health', action: openHealth },
  ]);
});

const health = lazy(async () => new (await import('./ui/health')).HealthDialog($<HTMLDialogElement>('#health')), loadFailed);
const openHealth = () => void health.use((d) => d.open());

const promptEl = $<HTMLDialogElement>('#prompt');
const shortcutsEl = $<HTMLDialogElement>('#shortcuts');
shortcutsEl.addEventListener('click', (e) => {
  if (e.target === shortcutsEl || (e.target as HTMLElement).closest('[data-done]')) {
    shortcutsEl.close();
  }
});
promptEl.querySelector('[data-cancel]')!.addEventListener('click', () => promptEl.close());

const seasonals = lazy(async () => new (await import('./ui/seasonals')).SeasonalsDialog(feed), loadFailed);
const openSeasonals = (pane: Pane) => {
  void seasonals.use((d) => d.open(pane.symbol, indexInfo(pane.symbol)?.alias ?? parseSymbol(pane.symbol).ticker));
};

const extras = lazy(async () => (await import('./ui/optionsAndYields')).optionsAndYields(grid, persist), loadFailed);
const openOptions = (pane: Pane) => void extras.use((x) => x.options.open(pane));
function syncOptions(pane: Pane) {
  if (pane.settings.options) {
    void extras.use((x) => x.options.sync(pane));
  }
}

const stockCalendar = lazy(async () => {
  const { StockCalendarDialog } = await import('./ui/stockCalendar');
  return new StockCalendarDialog({
    watchlists: () => settings.watchlists,
    holdings: () => holdings.map((h) => h.symbol),
    price: (symbol) => watchlist.priceOf(symbol),
    tickers: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    onSelect: selectSymbol,
  });
}, loadFailed);
const performanceTable = lazy(async () => {
  const { PerformanceTable } = await import('./ui/performanceTable');
  return new PerformanceTable({
    lists: () => watchlist.tableLists(holdings.map((h) => h.symbol)),
    daily: (symbol) => feed.fetchCandles(symbol, '1d', { limit: 500, batch: true }),
    tickers: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    onSelect: selectSymbol,
  });
}, loadFailed);
const openPerformance = (list = settings.activeWatchlist) => void performanceTable.use((d) => d.open(list));
const openCalendar = () => void stockCalendar.use((d) => d.open());

const watchlist = new Watchlist($('#watchlist'), feed, {
  openCalendar,
  openPerformance,
  lists: settings.watchlists,
  activeId: settings.activeWatchlist,
  onSelect: (symbol) => {
    selectSymbol(symbol);
    if (phone.matches) {
      sidebar.set(false);
    }
  },
  onChange: (lists, activeId) => {
    settings.watchlists = lists;
    settings.activeWatchlist = activeId;
    persist();
    alerts.followLists(lists);
  },
  alertOnList: (list) => void alerts.editList(list.id),
  alertOnNews: (list) => void alerts.editNewsAlert(list.id),
  prefetch: (symbol) => active().prefetch(symbol),
  loadFailed,
  columns: settings.watchlistColumns,
  onColumns: (columns) => {
    settings.watchlistColumns = columns;
    persist();
  },
  pickSymbol: (onPick) => search.open(onPick),
  prompt: (title, initial, action) => promptDialog(promptEl, title, initial, action),
  undo: undoToast,
});

const screener = lazy(async () => {
  const { Screener } = await import('./ui/screener');
  return new Screener($('#screener'), {
    start: (market, onRows, onState) => feed.screen(market, onRows, onState),
    onSelect: (symbol) => {
      selectSymbol(symbol);
      if (phone.matches) {
        sidebar.set(false);
      }
    },
    watchlistMenu: (s) => [watchlist.menuFor(s), watchlist.flagMenu(s)],
    candles: (symbol, interval, limit, background) => feed.fetchCandles(symbol, interval, { limit, background, batch: !background, regularHours: background }),
    openHeatmap,
    prefetch: (symbol) => active().prefetch(symbol),
    watchlists: () => settings.watchlists,
    tickers: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    scripts: () => loadScripts().then(() => scripts.all),
  });
}, loadFailed);

const heatmap = lazy(
  async () =>
    new (await import('./ui/heatmap')).HeatmapDialog({
      stockTokens: () => feed.stockTokens(),
      start: (market, onRows, onState) => feed.screen(market, onRows, onState),
      onSelect: selectSymbol,
    }),
  loadFailed,
);

function openHeatmap(market: ScreenerMarket) {
  void heatmap.use((d) => d.open(market));
}

function marketOf(symbol: string): ScreenerMarket {
  const { market, ticker } = parseSymbol(symbol);
  return market === 'us' ? 'us' : market === 'crypto' && isPerpetual(ticker) ? 'perps' : 'crypto';
}

const DRAWING_NAMES: Partial<Record<Tool, string>> = { long: 'Long position', short: 'Short position' };

const objectTree = lazy(async () => {
  const { ObjectTree } = await import('./ui/objectTree');
  return new ObjectTree($('#objects'), {
    onIndicator: (uid, act) => {
      const pane = active();
      const inst = pane.settings.indicators.find((i) => i.uid === uid);
      if (!inst) {
        return;
      }
      if (act === 'toggle') {
        updateIndicator(pane, uid, (i) => ({ ...i, hidden: !i.hidden }));
      } else if (act === 'settings') {
        void indicatorSettings.use((d) => d.open(inst));
      } else {
        removeIndicators(pane, [uid]);
      }
    },
    onIndicatorMenu: (uid, x, y) => showContextMenu(x, y, indicatorMenu(active(), uid)),
    framesItem: (ids) => drawingFrames(active(), ids),
    pane: active,
    prompt: (title, initial, action) => promptDialog(promptEl, title, initial, action),
    onReorderIndicators: (uids) => reorderIndicators(active(), uids),
    onRemoveDrawings: () => clearDrawings(active()),
    onShowDrawings: () => setDrawingsVisible(true),
  });
}, loadFailed);

const dataWindow = lazy(async () => new (await import('./ui/dataWindow')).DataWindowPanel($('#data-window')), loadFailed);
const dataWindowEl = $('#data-window');
let dataWindowFrame = 0;

const sideViews: Record<string, (view?: string) => void> = {
  trade: viewSwitch($('#trade'), KEYS.tradeView, (view) => {
    if (view === 'paper') {
      void paperPanel.use((p) => p.update());
    } else if (view === 'journal') {
      void journal.use((j) => j.update());
    } else if (view === 'ladder') {
      void ladder.use((l) => l.update());
    } else {
      void portfolioPanel.use((p) => p.update());
    }
  }),
  chart: viewSwitch($('#chart-tab'), KEYS.chartTabView, (view) => {
    if (view === 'data') {
      void dataWindow.use(() => scheduleDataWindow());
    } else {
      void objectTree.use(() => refreshObjects());
    }
  }),
};

function scheduleDataWindow() {
  if (dataWindowFrame || !dataWindow.current || dataWindowEl.closest('[hidden]')) {
    return;
  }
  dataWindowFrame = requestAnimationFrame(() => {
    dataWindowFrame = 0;
    const pane = grid.activePane;
    if (pane) {
      dataWindow.current?.render(parseSymbol(pane.symbol).ticker, pane.chart.dataWindow());
    }
  });
}

function refreshObjects() {
  const tree = objectTree.current;
  const pane = grid.activePane;
  if (!tree || !pane) {
    return;
  }
  tree.render({
    indicators: pane.settings.indicators.map((i) => ({
      uid: i.uid,
      label: indicatorName(pane, i.uid),
      hidden: !!i.hidden,
      away: pane.chart.onTimeframe(i) ? '' : framesLabel(i.frames),
    })),
    drawingsHidden: settings.drawingsHidden,
  });
}

const paperClient = new PaperClient(() => {
  paperPanel.current?.update();
  ladder.current?.update();
  syncTradeLines();
});

function showTab(pane: string, view?: string) {
  sidebar.set(true);
  document.querySelector<HTMLElement>(`.side-tabs [data-pane=${pane}]`)?.click();
  if (view) {
    sideViews[pane]?.(view);
  }
}

const paperPanel = lazy(async () => {
  const { PaperPanel } = await import('./ui/paperPanel');
  return new PaperPanel($('#paper'), {
    client: paperClient,
    symbol: () => active().symbol,
    chartPrice: () => active().chart.lastCandle()?.close,
    watch: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    onSelect: (symbol) => selectSymbol(symbol),
    prompt: (title, initial, action) => promptDialog(promptEl, title, initial, action),
  });
}, loadFailed);

const ladder = lazy(async () => {
  const { Ladder } = await import('./ui/ladder');
  return new Ladder($('#ladder'), {
    client: paperClient,
    symbol: () => active().symbol,
    chartPrice: () => (active().replaying ? undefined : active().chart.lastCandle()?.close),
    book: (symbol, onBook, live) => feed.orderBook(symbol, onBook, live),
  });
}, loadFailed);

const tradeBook = new TradeBook(() => {
  trades = tradeBook.trades;
  showTrades();
  void loadSplits();
});
let trades = tradeBook.trades;
let splits: Splits = new Map(Object.entries(read<Record<string, Split[]>>(KEYS.splits) ?? {}));
const counted = new WeakMap<Trade[], { portfolios: Portfolio[]; splits: Splits; shares: Trade[] }>();

function shares(list: Trade[]) {
  const { portfolios } = tradeBook;
  let held = counted.get(list);
  if (held?.portfolios !== portfolios || held.splits !== splits) {
    held = { portfolios, splits, shares: inTodaysShares(inKnownPortfolios(list, portfolios), splits) };
    counted.set(list, held);
  }
  return held.shares;
}

let holdings = holdingsOf(shares(trades));

function showTrades() {
  holdings = holdingsOf(shares(trades));
  syncTradeLines();
  portfolioPanel.current?.update();
  journal.current?.update();
}

async function loadSplits() {
  const symbols = [...new Set(trades.map((t) => t.symbol))];
  const found = await feed.fetchSplits(symbols).catch(() => ({}));
  const next = new Map([...splits, ...Object.entries(found)]);
  if (JSON.stringify([...next]) !== JSON.stringify([...splits])) {
    splits = next;
    write(KEYS.splits, Object.fromEntries(next));
    showTrades();
  }
}

const portfolioPanel = lazy(async () => {
  const { PortfolioPanel } = await import('./ui/portfolioPanel');
  return new PortfolioPanel($('#portfolio'), {
    trades: () => trades,
    shares,
    save: (next) => void tradeBook.save(next),
    portfolios: () => tradeBook.portfolios,
    savePortfolios: (next) => void tradeBook.savePortfolios(next),
    prompt: (title, initial, action) => promptDialog(promptEl, title, initial, action),
    symbol: () => active().symbol,
    chartPrice: () => active().chart.lastCandle()?.close,
    watch: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    search: (query) => feed.searchSymbols(query),
    bars: (symbol, interval, limit) => feed.fetchCandles(symbol, interval, { limit, batch: true }),
    onSelect: (symbol) => selectSymbol(symbol),
    onAlert: () => void alerts.editPortfolioAlert(),
  });
}, loadFailed);

const journal = lazy(async () => {
  const { JournalPanel } = await import('./ui/journalPanel');
  return new JournalPanel($('#journal'), {
    trades: () => trades,
    shares,
    portfolios: () => tradeBook.portfolios,
    save: (next) => void tradeBook.save(next),
    onSelect: (symbol) => selectSymbol(symbol),
  });
}, loadFailed);

function viewSwitch(root: HTMLElement, key: string, onShow: (view: string) => void) {
  const buttons = [...root.querySelectorAll<HTMLElement>('.side-views [data-view]')];
  const views = buttons.map((b) => b.dataset.view!);
  const show = (view = read<string>(key) ?? views[0]) => {
    const shown = views.includes(view) ? view : views[0];
    write(key, shown);
    for (const b of buttons) {
      b.classList.toggle('active', b.dataset.view === shown);
      b.setAttribute('aria-selected', String(b.dataset.view === shown));
    }
    for (const panel of root.querySelectorAll<HTMLElement>(':scope > [data-view]')) {
      panel.hidden = panel.dataset.view !== shown;
    }
    onShow(shown);
  };
  for (const b of buttons) {
    b.addEventListener('click', () => show(b.dataset.view));
  }
  return show;
}

const infoPanel = lazy(async () => {
  const { InfoPanel } = await import('./ui/infoPanel');
  return new InfoPanel($('#info'), {
    symbol: () => active().symbol,
    chartPrice: () => active().chart.lastCandle()?.close,
    watch: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    news: (symbol) => feed.fetchNews(symbol),
    daily: (symbol) => feed.fetchCandles(symbol, '1d', { limit: 370, batch: true }),
    readNote: loadNote,
    writeNote: (symbol, note) => {
      saveNote(symbol, note);
      watchlist.render();
    },
  });
}, loadFailed);

function tradeLines(symbol: string): TradeLine[] {
  const account = paperClient.account;
  const qty = (q: number) => String(Number(Math.abs(q).toPrecision(8)));
  const lines: TradeLine[] = [];
  const held = settings.holdingLine ? holdings.find((h) => h.symbol === symbol) : undefined;
  if (held) {
    lines.push({ price: held.cost, label: `Holding ${qty(held.qty)}`, tone: 'holding' });
  }
  if (!account) {
    return lines;
  }
  for (const p of account.positions) {
    if (p.symbol === symbol) {
      lines.push({ price: p.avgPrice, label: `${p.qty > 0 ? 'Long' : 'Short'} ${qty(p.qty)}`, tone: p.qty > 0 ? 'up' : 'down' });
    }
  }
  for (const o of account.orders) {
    if (o.symbol !== symbol || o.price === undefined) {
      continue;
    }
    if (o.type === 'trailing') {
      const label = `${o.reduceOnly ? 'Trailing stop' : `${o.side === 'buy' ? 'Buy' : 'Sell'} trailing stop`} ${qty(o.qty)}`;
      lines.push({ price: o.price, label, tone: o.reduceOnly ? 'down' : 'order' });
    } else if (o.reduceOnly) {
      lines.push({ id: o.id, price: o.price, label: `${o.type === 'limit' ? 'Take profit' : 'Stop loss'} ${qty(o.qty)}`, tone: o.type === 'limit' ? 'up' : 'down' });
    } else {
      lines.push({ id: o.id, price: o.price, label: `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type} ${qty(o.qty)}`, tone: 'order' });
    }
  }
  return lines;
}

function syncTradeLines() {
  for (const p of grid.panes.filter((x) => !x.replaying)) {
    p.chart.setTradeLines(tradeLines(p.symbol));
    p.chart.setTradeMarks(settings.tradeMarks ? tradeMarks(trades, p.symbol, shares(trades)) : []);
  }
}

const alerts = new AlertCenter(feed, {
  scriptSource: (hash) => scripts.sourceByHash(hash),
  watchlists: () => settings.watchlists,
  choices: alertChoices,
  openSymbol: (symbol) => selectSymbol(symbol),
  newAlert: () => void createAlert(),
  onLines: () => syncAlertLines(),
  loadFailed,
});

const strategyReport = lazy(
  async () =>
    new (await import('./ui/strategyReport')).StrategyReportDialog($<HTMLDialogElement>('#strategy-report')),
  loadFailed,
);

function syncAlertLines() {
  for (const p of grid.panes) {
    p.chart.setAlertLines(alerts.lines(p.symbol));
    p.chart.setAlertBells(alerts.bells(p.symbol));
  }
}

const framesDialog = lazy(() => import('./ui/framesDialog'), loadFailed);
const drawingSettings = lazy(() => import('./ui/drawingSettings'), loadFailed);
const drawingEditor = (pane: Pane) => ({ chart: pane.chart, dialog: promptEl, remember: rememberStyle });
const editDrawing = (pane: Pane, id: string) => void drawingSettings.use((m) => m.editDrawing(drawingEditor(pane), id));
const sizePosition = (pane: Pane, id: string) => void drawingSettings.use((m) => m.sizePosition(drawingEditor(pane), id));

const sideTabs = $('.side-tabs');
const markTabsOverflow = () => {
  const { scrollLeft, scrollWidth, clientWidth } = sideTabs;
  sideTabs.classList.toggle('more-left', scrollLeft > 1);
  sideTabs.classList.toggle('more-right', scrollLeft + clientWidth < scrollWidth - 1);
};
sideTabs.addEventListener('scroll', markTabsOverflow, { passive: true });
new ResizeObserver(markTabsOverflow).observe(sideTabs);

for (const tab of document.querySelectorAll<HTMLElement>('.side-tabs [data-pane]')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll<HTMLElement>('.side-tabs [data-pane]')) {
      t.classList.toggle('active', t === tab);
      t.setAttribute('aria-selected', String(t === tab));
    }
    for (const pane of document.querySelectorAll<HTMLElement>('.side-pane')) {
      pane.hidden = pane.dataset.pane !== tab.dataset.pane;
    }
    if (tab.dataset.pane === 'alerts') {
      alerts.showPanel();
    }
    if (tab.dataset.pane === 'screen') {
      void screener.use(() => {});
    }
    sideViews[tab.dataset.pane!]?.();
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (tab.dataset.pane === 'info') {
      void infoPanel.use((p) => p.update());
    }
  });
}

const phoneTabs = new PhoneTabs((open) => sidebar.set(open));
const sidebar = new Sidebar(settings, persist, phone, () => phoneTabs.sync());

const createAlert = (price = active().chart.lastCandle()?.close) => alerts.create(active().symbol, price);

function saveOpenCharts() {
  for (const pane of grid.panes) {
    const chart = pane.openChart();
    if (chart) {
      chartData.save(...chart);
    }
  }
}
// Async storage writes started while a page unloads are dropped, so open charts are saved while it is still alive.
let saveChartsTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSaveCharts() {
  clearTimeout(saveChartsTimer);
  saveChartsTimer = setTimeout(saveOpenCharts, 1000);
}
setInterval(saveOpenCharts, SAVE_CHARTS_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveOpenCharts();
  }
});

const resetViewItem = (pane: Pane): MenuItem => ({ label: 'Reset chart view', hint: 'Alt+R', action: () => pane.chart.resetView() });
const goToDateItem: MenuItem = { label: 'Go to date…', hint: 'Alt+G', action: () => void goToDate() };

const chartSettings = lazy(() => import('./ui/chartSettings'), loadFailed);

const chartSettingsItem: MenuItem = { label: 'Chart settings…', action: openChartSettings };

function openChartSettings() {
  void chartSettings.use(async ({ CHART_OPTIONS, editChartSettings }) => {
    const current = Object.fromEntries(CHART_OPTIONS.map((k) => [k, settings[k]])) as unknown as ChartOptions;
    await editChartSettings(current, settings.theme, touchScreen.matches, applyChartOptions, openKeys);
    persist();
  });
}

function applyChartOptions(next: ChartOptions) {
  const was = { ...settings };
  Object.assign(settings, next);
  const changed = (key: keyof ChartOptions) => was[key] !== next[key];
  if (changed('typeface')) {
    applyFont();
  }
  if (changed('cryptoSource')) {
    crypto.setMode(failoverMode(settings.cryptoSource));
    renderStatus();
  }
  if (changed('holdingLine') || changed('tradeMarks')) {
    syncTradeLines();
  }
  for (const p of grid.panes) {
    if (changed('look')) {
      p.chart.setLook(settings.theme, settings.look);
    }
    if (changed('countdown')) {
      p.setCountdown(settings.countdown);
    }
    if (changed('events')) {
      p.setEventsShown(settings.events);
    }
    if (changed('liquidations')) {
      p.setLiquidationsShown(settings.liquidations);
    }
    if (changed('touchOffset')) {
      p.chart.setTouchOffset(settings.touchOffset);
    }
    if (changed('timeZone')) {
      p.setTimeZone(settings.timeZone);
    }
  }
}

function showChartMenu(pane: Pane, info: ChartContextInfo) {
  const { chart } = pane;
  const items: MenuItem[] = [resetViewItem(pane), goToDateItem, 'separator'];
  const { drawingId, indicatorUid, price, alertId } = info;
  const alert = alertId && alerts.alerts.find((a) => a.id === alertId);
  if (alert) {
    items.push(
      { label: 'Edit alert…', action: () => void alerts.edit(alert.id) },
      { label: alert.active ? 'Pause alert' : 'Resume alert', action: () => alerts.toggle(alert.id) },
      { label: 'Delete alert', danger: true, action: () => alerts.remove(alert.id) },
      'separator',
    );
  }
  const drawing = drawingId && chart.getDrawing(drawingId);
  if (drawing) {
    items.push(...drawingMenu(pane, drawing), 'separator');
  }
  if (indicatorUid) {
    items.push(...indicatorMenu(pane, indicatorUid));
    if (!info.mainPane) {
      items.push({ label: 'Auto-scale pane', action: () => chart.autoScale(indicatorUid) });
    }
    items.push('separator');
  }
  if (BOXED.has(pane.settings.chartType)) {
    const box = formatPrice(chart.boxSize, pricePrecision(chart.boxSize));
    items.push(
      {
        label: pane.settings.chartType === 'kagi' ? 'Reversal amount…' : 'Box size…',
        hint: pane.settings.renkoBox === null ? `ATR ${box}` : box,
        action: () => void askBoxSize(pane),
      },
      'separator',
    );
  }
  if (info.region === 'priceAxis' && info.mainPane) {
    const mode = chart.scaleMode;
    const toggle = (m: ScaleMode) => chart.setScaleMode(mode === m ? 'linear' : m);
    items.push(
      { label: 'Auto-scale price', action: () => chart.autoScale() },
      { label: 'Logarithmic scale', checked: mode === 'log', action: () => toggle('log') },
      { label: 'Percent scale', checked: mode === 'percent', action: () => toggle('percent') },
      { label: 'Indexed to 100', checked: mode === 'indexed', action: () => toggle('indexed') },
      { label: 'Flip scale', checked: chart.scaleFlipped, action: () => chart.setScaleFlipped(!chart.scaleFlipped) },
      'separator',
    );
  }
  if (price !== undefined) {
    const text = formatPrice(price, info.precision);
    const underZero = price <= 0 && (chart.lastCandle()?.low ?? 0) > 0;
    if (info.mainPane && !underZero) {
      items.push(
        { label: `Add alert at ${text}`, hint: 'Alt+A', action: () => void createAlert(price) },
        { label: `Add horizontal line at ${text}`, action: () => chart.addHorizontalLine(price) },
      );
    }
    items.push({ label: `Copy price ${text}`, action: () => copyText(text.replace(/,/g, '')) }, 'separator');
  }
  if (info.region === 'priceAxis' || drawing || alert) {
    showContextMenu(info.clientX, info.clientY, [...items, chartSettingsItem]);
    return;
  }
  const general: MenuItem[] = [];
  general.push({ label: 'Indicators…', hint: '/', action: () => openIndicators() });
  general.push({ label: 'Seasonals…', action: () => openSeasonals(pane) });
  if (pane.extendedHoursApplies) {
    const on = pane.settings.showExtendedHours;
    general.push({ label: 'Extended hours', checked: on, action: () => pane.setExtendedHours(!on) });
  }
  if (parseSymbol(pane.symbol).market === 'crypto') {
    general.push({
      label: 'Order book heatmap',
      checked: settings.orderBook,
      action: () => {
        settings.orderBook = !settings.orderBook;
        persist();
        for (const p of grid.panes) {
          p.setOrderBookShown(settings.orderBook);
        }
      },
    });
  }
  if (parseSymbol(pane.symbol).market === 'us') {
    general.push({ label: 'Adjust for dividends', checked: pane.dividends, action: () => pane.toggleDividends() });
    general.push({ label: 'Options…', action: () => openOptions(pane) });
  }
  if (grid.panes.length > 1) {
    general.push({ label: 'Close chart', action: () => grid.close(pane) });
  }
  general.push({ label: 'Command palette…', hint: 'Ctrl+K', action: () => void palette.use((p) => p.open()) });
  if (!handheld.matches) {
    general.push({ label: 'Keyboard shortcuts', hint: '?', action: () => shortcutsEl.showModal() });
  }
  general.push({ label: 'Alpaca keys…', action: openKeys });
  general.push({ label: 'Server health', action: openHealth });
  general.push(...installItems());
  general.push(
    'separator',
    watchlist.menuFor(pane.symbol),
    watchlist.flagMenu(pane.symbol),
    'separator',
    {
      caption: 'Export',
      choices: [
        { value: 'download', label: 'Image', title: 'Download chart image (Alt+S)' },
        { value: 'clipboard', label: 'Copy', title: 'Copy chart image' },
        { value: 'csv', label: 'CSV', title: 'Export chart data (CSV)' },
      ],
      closes: true,
      pick: (v) => (v === 'csv' ? pane.exportCsv() : snapshot(v as 'download' | 'clipboard')),
    },
    'separator',
    { label: 'Remove all drawings', danger: true, disabled: chart.removableDrawings() === 0, action: () => clearDrawings(pane) },
    {
      label: 'Remove all indicators',
      danger: true,
      disabled: !pane.settings.indicators.length,
      action: () => removeIndicators(pane, pane.settings.indicators.map((i) => i.uid)),
    },
  );
  general.push('separator', chartSettingsItem, { label: `tickr ${__TICKR_VERSION__}`, hint: 'Copy', action: () => copyText(`tickr ${__TICKR_VERSION__}`) });
  if (handheld.matches) {
    items.push(chartSettingsItem, { label: 'More', submenu: () => general.filter((i) => i !== chartSettingsItem) });
  } else {
    items.push(...general);
  }
  showContextMenu(info.clientX, info.clientY, items);
}

function paletteCommands(query: string): Command[] {
  const pane = active();
  const out: Command[] = [];
  const add = (group: string, label: string, run: () => void, hint?: string, keywords?: string, alias?: string) =>
    out.push({ group, label, run, hint, keywords, alias });
  if (query) {
    add('Symbol', `Search symbols for “${query}”`, () => search.open(selectSymbol, query.toUpperCase()));
  }
  for (const symbol of new Set(settings.watchlists.flatMap((l) => l.symbols))) {
    add('Symbol', parseSymbol(symbol).ticker, () => selectSymbol(symbol), undefined, symbol);
  }
  for (const [, list] of INTERVAL_PRESETS) {
    for (const iv of list) {
      add('Interval', intervalName(iv), () => setPaneInterval(pane, iv), intervalLabel(iv), iv, iv.toLowerCase());
    }
  }
  for (const o of chartTypeEl.options) {
    add('Chart type', o.text, () => {
      pane.setChartType(o.value as ChartType);
      chartTypeEl.value = o.value;
    });
  }
  const catalog = [...INDICATORS, ...registeredIndicators()];
  for (const def of catalog) {
    const addIt = () => pane.setIndicators(withInstance(pane.settings.indicators, { uid: newId(), id: def.id, params: defaultParams(def) }));
    add('Add indicator', def.name, addIt, undefined, `${def.group} ${def.author ?? ''}`, def.id);
  }
  for (const [tool, info] of TOOLS) {
    add('Draw', info.label, () => selectTool(tool), info.key);
  }
  add('Draw', 'Long position', () => selectTool('long'), 'Alt+L');
  add('Draw', 'Short position', () => selectTool('short'), 'Alt+K');
  for (const l of savedLayouts) {
    add('Layout', `Open ${l.name}`, () => openLayout(l));
  }
  for (const [, list] of LAYOUT_ROWS) {
    for (const layout of list) {
      add('Layout', LAYOUTS[layout].label, () => grid.setLayout(layout));
    }
  }
  add('Chart', `Note on ${parseSymbol(pane.symbol).ticker}`, () => {
    showTab('info');
    void infoPanel.use((p) => p.focusNote());
  });
  const tab = (name: string, pane: string, view?: string) =>
    add('Show', name, () => {
      showTab(pane, view);
    });
  tab('Watchlist', 'watch');
  tab('Alerts', 'alerts');
  tab('Screener', 'screen');
  add('Show', 'Market heatmap', () => openHeatmap(marketOf(pane.symbol)), undefined, 'crypto stocks perps treemap');
  add('Show', 'Yield curve', () => void extras.use((x) => x.yields.open()));
  tab('Objects on the chart', 'chart', 'objects');
  tab('Data window', 'chart', 'data');
  tab('Portfolio', 'trade', 'portfolio');
  tab('Trading journal', 'trade', 'journal');
  tab('Paper trading', 'trade', 'paper');
  tab('Depth-of-market ladder', 'trade', 'ladder');
  tab('Symbol info and fundamentals', 'info');
  add('Show', 'Watchlist performance', () => openPerformance(), undefined, 'table compare returns volatility rating week month year');
  add('Show', 'Earnings and dividends', openCalendar, undefined, 'calendar ex-dividend reports');
  add('Alerts', 'New alert', () => void createAlert(), 'Alt+A');
  add('Alerts', 'Earnings and news alert…', () => void alerts.editNewsAlert(), undefined, 'report results filing story headline');
  add('Alerts', 'Portfolio alert…', () => void alerts.editPortfolioAlert(), undefined, 'portfolio day loss holding move');
  add('Alerts', 'Send alerts to Telegram, Discord, ntfy…', () => alerts.openNotifiers());
  add('Chart', 'Indicators…', () => openIndicators(), '/');
  add('Chart', 'Compare symbol…', () => search.open((id) => pane.addComparison(id)));
  add('Chart', 'Seasonals', () => openSeasonals(pane), undefined, 'yearly seasonality');
  if (parseSymbol(pane.symbol).market === 'us') {
    add('Chart', 'Options…', () => openOptions(pane));
  }
  add('Chart', pane.replaying ? 'Stop bar replay' : 'Bar replay', () => pane.toggleReplay());
  add('Chart', 'Chart settings…', openChartSettings, undefined, 'candle colors background grid crosshair font time zone countdown');
  add('Chart', 'Reset chart view', () => pane.chart.resetView(), 'Alt+R');
  if (grid.panes.length > 1 && !phone.matches) {
    add('Layout', grid.maximized ? 'Show all charts' : 'Maximize chart', () => grid.toggleMaximized(pane), 'Alt+Enter');
  }
  add('Chart', 'Go to date…', () => void goToDate(), 'Alt+G');
  add('Chart', settings.drawingsHidden ? 'Show all drawings' : 'Hide all drawings', () => setDrawingsVisible(settings.drawingsHidden));
  add('Chart', 'Remove all drawings', () => clearDrawings(pane));
  add('Chart', 'Download chart image', () => snapshot('download'), 'Alt+S');
  add('Chart', 'Copy chart image', () => snapshot('clipboard'));
  add('Chart', 'Export chart data (CSV)', () => pane.exportCsv());
  add('App', settings.theme === 'dark' ? 'Light theme' : 'Dark theme', () => $('#theme-btn').click(), undefined, 'theme');
  add('App', settings.sidebar ? 'Hide sidebar' : 'Show sidebar', () => $('#sidebar-btn').click());
  add('App', 'Back up everything…', () => void backUp());
  add('App', 'Restore from backup…', () => pickBackup());
  add('App', 'Keyboard shortcuts', () => shortcutsEl.showModal(), '?');
  add('App', 'Alpaca keys…', openKeys, undefined, 'api key connect us stocks replace reset remove disconnect');
  add('App', 'Server health', openHealth, undefined, 'status alerts alpaca disk');
  if (installPrompt) {
    add('App', 'Install tickr app…', installApp);
  }
  return out;
}

const palette = lazy(async () => {
  const { CommandPalette } = await import('./ui/commandPalette');
  return new CommandPalette($<HTMLDialogElement>('#palette'), paletteCommands);
}, loadFailed);

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  const pane = active();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's' && settingsSync.available) {
    e.preventDefault();
    void saveToDevices();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    void loadScripts();
    if (!palette.current?.isOpen) {
      void palette.use((p) => p.open());
    }
    return;
  }
  if (pane.replaying && e.shiftKey && e.key === 'ArrowRight') {
    e.preventDefault();
    pane.stepReplay();
    return;
  }
  if (e.altKey && e.code === 'KeyR') {
    e.preventDefault();
    pane.chart.resetView();
    return;
  }
  if (e.altKey && e.key === 'Enter' && grid.panes.length > 1 && !phone.matches) {
    e.preventDefault();
    grid.toggleMaximized(pane);
    return;
  }
  if (e.altKey && e.code === 'KeyG') {
    e.preventDefault();
    void goToDate();
    return;
  }
  if (e.altKey && e.code === 'KeyS') {
    e.preventDefault();
    snapshot('download');
    return;
  }
  if (e.altKey && e.code === 'KeyA' && !alerts.dialogOpen) {
    e.preventDefault();
    void createAlert();
    return;
  }
  if (e.altKey && SHORTCUTS[e.code] && !search.isOpen && !indicators.current?.isOpen && !indicatorSettings.current?.isOpen) {
    e.preventDefault();
    selectTool(SHORTCUTS[e.code]);
    return;
  }
  if (
    search.isOpen ||
    indicators.current?.isOpen ||
    indicatorSettings.current?.isOpen ||
    alerts.dialogOpen ||
    palette.current?.isOpen ||
    promptEl.open ||
    shortcutsEl.open
  ) {
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) {
    return;
  }
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') {
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    openIndicators();
  } else if (e.key === '?') {
    e.preventDefault();
    shortcutsEl.showModal();
  } else if (/^[0-9]$/.test(e.key)) {
    e.preventDefault();
    void askInterval(e.key);
  } else if (/^[a-z]$/i.test(e.key)) {
    e.preventDefault();
    search.open(selectSymbol, e.key.toUpperCase());
  }
});

document.documentElement.dataset.theme = settings.theme;
sidebar.apply();
applyFont();
grid.build();
if (linkedSymbol && !linkedSymbol.includes(':')) {
  void openLinkedTicker(linkedSymbol);
}
applyMagnet();
setDrawingsVisible(!settings.drawingsHidden);
const alertsStarted = alerts.start();
const paperStarted = paperClient.start();
const tradesStarted = tradeBook.start();
void loadSplits();
// Registered up front, not only for push, so the browser offers to install tickr as an app.
void navigator.serviceWorker?.register('/sw.js').catch(() => {});
if (grid.panes.some((p) => usesScripts(p.settings.indicators))) {
  void loadScripts();
}
void Promise.all([alertsStarted, paperStarted, tradesStarted]).then(finishRestore);
const settingsSync = new SettingsSync(localStorage, {
  pending: () => toast('Settings changed on another device', 'Click to reload with them.', () => void settingsSync.applyAndReload()),
  unsaved: (count) => {
    const button = $('#layout-btn');
    button.classList.toggle('unsaved', count > 0);
    button.title = count > 0 ? `Chart layout · unsaved changes (Ctrl+S saves them)` : 'Chart layout';
  },
});
void settingsSync.start();
shareConnections(serverStream);
void import('./ui/tooltip').then((m) => m.installTooltips(), () => {});

const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1500));
idle(() => {
  void symbolSearch.use(() => {});
  idle(() => void Promise.all([import('./ui/indicatorDialog'), import('./ui/indicatorSettings'), import('./ui/drawingSettings')]).catch(() => {}));
});
