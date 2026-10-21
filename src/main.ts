import './styles.css';
import { CONDITIONS, studyText, type Alert, type AlertEvent, type AlertLine, type AlertStudy } from './alerts';
import { AlertSync } from './alertSync';
import { download } from './export';
import type { Backup } from './backup';
import { takePendingRestore } from './pendingRestore';
import { BOXED, type AlertBell, type ChartContextInfo, type ChartType, type TradeLine } from './chart/Chart';
import {
  DRAWING_COLORS,
  flipPosition,
  isNote,
  isPosition,
  newId,
  styleable,
  type DashStyle,
  type Drawing,
  type DrawingStyle,
  type Tool,
} from './chart/drawings';
import { formatDuration, formatPrice, pricePrecision } from './chart/format';
import type { LegendAction } from './chart/legend';
import { darkTheme, lightTheme } from './chart/theme';
import { setFontFamily, SYSTEM_FONTS } from './chart/fonts';
import type { ZonePreference } from './chart/timeZone';
import { CandleCache } from './data/candleCache';
import { readCharts, saveCharts } from './data/savedCharts';
import { createFeeds } from './data/feeds';
import type { ScreenerMarket } from './data/screener';
import { INDICES, indexEtf, indexInfo, indexSymbol } from './data/indices';
import { ScriptLibrary, scriptIndicatorId, type UserScript } from './scripts';
import { hashScript } from '../shared/scripts';
import type { Ticker } from './data/types';
import { extendedQuote, marketState } from './data/marketHours';
import { intervalLabel, intervalMs, intervalName, parseInterval, type Interval } from './data/intervals';
import { INDEX_EXCHANGE, isPerpetual, parseSymbol, qualify, symbolId } from './data/symbols';
import {
  INDICATORS,
  defaultParams,
  indicatorById,
  registeredIndicators,
  seriesOf,
  withInstance,
  type IndicatorAlert,
  type IndicatorInstance,
} from './indicators/registry';
import { LAYOUTS, MAX_PANES, areaName, layoutIcon, paneCount, planClose, planDrop, zoneAt, type DropZone } from './layouts';
import { Pane, type PaneHost } from './pane';
import {
  loadLayouts,
  loadSettings,
  loadTemplates,
  paneSettings,
  saveDrawings,
  saveLayouts,
  saveSettings,
  saveTemplates,
  SIDEBAR_WIDTH,
  type Layout,
  type IndicatorTemplate,
  type ToolGroup,
  type SavedLayout,
} from './store';
import { copyText, showContextMenu, type MenuItem } from './ui/contextMenu';
import { lazy } from './ui/lazy';
import { PaperClient } from './paperClient';
import { alertTargets, targetOf, type AlertTarget } from './drawingAlerts';
import type { Command } from './ui/commandPalette';
import { ListAlerts } from './listAlerts';
import type { ListAlert } from '../shared/listAlerts';
import { timeframesFor } from './indicators/timeframe';
import { chime, desktopNotify, ensureNotificationPermission, toast, undoToast } from './ui/notify';
import { promptDialog } from './ui/prompt';
import { SYMBOL_DRAG_TYPE, Watchlist } from './ui/watchlist';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => {
  const el = document.querySelector<T>(sel);
  if (!el) {
    throw new Error(`Missing element ${sel}`);
  }
  return el;
};

const { feed, stocks } = createFeeds();
const savedCharts = readCharts();
const settings = loadSettings();
const loadFailed = () => toast('Couldn’t open this', 'Check your connection, or reload the page if tickr was just updated.');
let savedLayouts = loadLayouts();
const currentLayout = () => savedLayouts.find((l) => l.id === settings.currentLayout);
// The open saved layout follows every change, the way a document autosaves.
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


const panesEl = $('#panes');
const press = (el: Element, on: boolean) => {
  el.classList.toggle('active', on);
  el.setAttribute('aria-pressed', String(on));
};
// On a phone the watchlist is a sheet over the chart, so its open state is per visit and never persisted.
const phone = matchMedia('(max-width: 820px)');
let panes: Pane[] = [];
let activePane: Pane | null = null;
const active = () => activePane ?? panes[0];

const host: PaneHost = {
  feed,
  candles: new CandleCache(),
  saved: async (key, maxAge) => {
    const chart = (await savedCharts).get(key);
    return chart && Date.now() - chart.at <= maxAge ? chart.candles : null;
  },
  stocks,
  persist,
  activate: (pane) => activate(pane),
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
    if (pane !== active()) {
      return;
    }
    paperPanel.current?.symbolChanged();
    infoPanel.current?.update();
    renderToolbar();
    scheduleWarmUp();
  },
  onContextMenu: (pane, info) => showChartMenu(pane, info),
  onIndicatorAction: (pane, uid, action, x, y) => onIndicatorAction(pane, uid, action, x, y),
  onToolChange: (pane, tool) => {
    if (pane === active()) {
      renderTools(tool);
    }
  },
  onHistoryChange: (pane) => {
    if (pane === active()) {
      renderUndo();
    }
  },
  onDrawingsChange: (pane, drawings) => {
    saveDrawings(pane.symbol, drawings);
    followDrawings(pane.symbol, drawings);
    for (const other of panes) {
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
    if (pane !== activePane) {
      return;
    }
    refreshObjects();
    scheduleDataWindow();
  },
  onSelectionChange: (pane, id) => {
    if (pane === activePane) {
      objectTree.current?.select(id);
    }
  },
  onAlertMove: (id, price) => updateAlert(id, (a) => ({ ...a, price, active: true, fired: undefined })),
  onTradeMove: (id, price) =>
    void paperClient.move(id, Number(price.toFixed(pricePrecision(price)))).catch((e: unknown) => {
      toast('Couldn’t move the order', e instanceof Error ? e.message : String(e));
      syncTradeLines();
    }),
  onViewChange: (pane, from, to) => {
    if (settings.syncTime) {
      for (const other of panes) {
        if (other !== pane) {
          other.chart.showTimeRange(from, to);
        }
      }
    }
  },
  onCrosshair: (pane, time) => {
    if (pane === activePane) {
      scheduleDataWindow();
    }
    if (!settings.syncCrosshair) {
      return;
    }
    for (const other of panes) {
      if (other !== pane) {
        other.chart.setSyncedTime(time);
      }
    }
  },
  onReplayChange: (pane) => {
    if (pane === active()) {
      press($('#replay-btn'), pane.replay.active);
    }
  },
  alertLines: (symbol) =>
    alerts.filter((a) => a.symbol === symbol && !a.line).map(({ id, price, active }) => ({ id, price, active })),
  alertBells: (symbol) => alertBells(symbol),
  onAlertBell: (drawingId) => {
    const alert = alerts.find((a) => a.line?.drawingId === drawingId);
    if (alert) {
      void editAlert(alert.id);
    }
  },
  connectStocks: () => void connectStocks.use((d) => d.open()),
  searchSymbol: (query) => search.open(selectSymbol, query),
  closePane: (pane) => closePane(pane),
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
      }),
    );
  },
  toast,
};

window.addEventListener('online', () => panes.forEach((p) => p.retryNow()));

function applySharedOptions(pane: Pane) {
  pane.chart.setTheme(settings.theme === 'dark' ? darkTheme : lightTheme);
  pane.chart.setMagnet(settings.magnet);
  pane.setCountdown(settings.countdown);
  pane.setEventsShown(settings.events);
  pane.setLiquidationsShown(settings.liquidations);
  pane.setOrderBookShown(settings.orderBook);
  pane.chart.setDrawingDefaults(settings.drawingStyles);
  pane.chart.setDrawingsVisible(!settings.drawingsHidden);
  pane.chart.setVolumeVisible(settings.volume);
  pane.setTimeZone(settings.timeZone);
}

function timeZoneRow(pane: Pane): MenuItem {
  return {
    caption: 'Time',
    choices: [
      { value: 'exchange', label: `Exchange (${pane.exchangeZoneName})`, title: 'The market’s own clock' },
      { value: 'local', label: 'Local', title: 'This computer’s time zone' },
      { value: 'utc', label: 'UTC' },
    ],
    selected: settings.timeZone,
    closes: true,
    pick: (zone) => {
      settings.timeZone = zone as ZonePreference;
      persist();
      for (const p of panes) {
        p.setTimeZone(settings.timeZone);
      }
    },
  };
}

function buildPanes() {
  const count = paneCount(settings.layout);
  const template = active()?.settings ?? settings.panes[0];
  while (settings.panes.length < count) {
    settings.panes.push(paneSettings(structuredClone(template)));
  }
  settings.panes.length = count;
  while (panes.length > count) {
    panes.pop()!.destroy();
  }
  for (let i = panes.length; i < count; i++) {
    const pane = new Pane(panesEl, settings.panes[i], host);
    applySharedOptions(pane);
    panes.push(pane);
    void pane.load();
  }
  arrangePanes();
  activePane = null;
  activate(panes[Math.min(settings.activePane, count - 1)]);
  persist();
}

const WARM_UP_DELAY_MS = 1500;
const WARM_UP_LIMIT = 30;
const SAVE_CHARTS_MS = 10_000;
let warmUpTimer: ReturnType<typeof setTimeout> | undefined;
let warmUpRun = 0;

// Fetches the active chart on its favourite intervals, nearest first, then the watchlist's charts at its interval, in
// the background, so switching to any of them paints at once. Two at a time and capped, so a long list never crowds
// out the chart being looked at or a provider's limits.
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
    const symbols = [...new Set(settings.watchlists.flatMap((l) => l.symbols))].filter(servable).slice(0, WARM_UP_LIMIT);
    const queue = [...intervals, ...symbols.map((s) => [s, pane.settings.interval] as const)];
    const worker = async () => {
      for (let next = queue.shift(); next && run === warmUpRun; next = queue.shift()) {
        await pane.prefetch(...next);
      }
    };
    void Promise.all([worker(), worker()]);
  }, WARM_UP_DELAY_MS);
}

function activate(pane: Pane) {
  if (pane === activePane) {
    return;
  }
  activePane = pane;
  settings.activePane = panes.indexOf(pane);
  persist();
  for (const p of panes) {
    p.root.classList.toggle('active', p === pane && panes.length > 1);
    p.chart.setFocused(p === pane);
    if (p !== pane) {
      p.chart.setTool('cursor');
    }
  }
  renderToolbar();
  refreshObjects();
  scheduleDataWindow();
  paperPanel.current?.symbolChanged();
  infoPanel.current?.update();
}

function applyWorkingSet(source: SavedLayout, layoutId: string | null) {
  settings.currentLayout = layoutId;
  settings.layout = source.layout;
  settings.activePane = source.activePane;
  settings.syncSymbol = source.syncSymbol;
  settings.syncCrosshair = source.syncCrosshair;
  settings.syncInterval = source.syncInterval;
  settings.syncTime = source.syncTime;
  settings.panes = structuredClone(source.panes);
  panes.forEach((p) => p.destroy());
  panes = [];
  activePane = null;
  buildPanes();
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
  const layout: SavedLayout = { id: newId(), name, updated: 0, layout: '1', activePane: 0, syncSymbol: false, syncCrosshair: true, syncInterval: false, syncTime: false, panes: [] };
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

function arrangePanes() {
  panesEl.dataset.layout = settings.layout;
  panesEl.classList.toggle('multi', panes.length > 1);
  panesEl.style.gridTemplate = LAYOUTS[settings.layout].template;
  panes.forEach((p, i) => (p.root.style.gridArea = areaName(i)));
}

const LAYOUT_ROWS: [string, Layout[]][] = [
  ['1 to 3', ['1', '2v', '2h', '3', '3r', '3t', '3b', '3v', '3h']],
  ['4 to 9', ['4', '5', '6', '7', '8', '9']],
  ['10 to 16', ['10', '11', '12', '13', '14', '15', '16']],
];

const dropPreview = Object.assign(document.createElement('div'), { className: 'drop-preview', hidden: true });
panesEl.parentElement!.append(dropPreview);
let draggedSymbol: string | null = null;
document.addEventListener('dragstart', (e) => {
  draggedSymbol = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol ?? null;
});
document.addEventListener('dragend', () => {
  draggedSymbol = null;
  dropPreview.hidden = true;
});

function dropTarget(e: DragEvent): { index: number; zone: DropZone } | null {
  const index = panes.findIndex((p) => p.root.contains(e.target as Node));
  if (index < 0) {
    return null;
  }
  const rect = panes[index].root.getBoundingClientRect();
  const zone = zoneAt((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
  return { index, zone: phone.matches || panes.length >= MAX_PANES ? 'center' : zone };
}

function showDropPreview({ index, zone }: { index: number; zone: DropZone }) {
  const pane = panes[index].root.getBoundingClientRect();
  const wrap = panesEl.getBoundingClientRect();
  const half = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5], center: [0, 0, 1, 1] }[zone];
  Object.assign(dropPreview.style, {
    left: `${pane.left - wrap.left + half[0] * pane.width}px`,
    top: `${pane.top - wrap.top + half[1] * pane.height}px`,
    width: `${half[2] * pane.width}px`,
    height: `${half[3] * pane.height}px`,
  });
  const ticker = draggedSymbol ? parseSymbol(draggedSymbol).ticker : 'Symbol';
  dropPreview.textContent = zone === 'center' ? `Show ${ticker} here` : `New ${ticker} chart`;
  dropPreview.hidden = false;
}

panesEl.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes(SYMBOL_DRAG_TYPE)) {
    return;
  }
  const target = dropTarget(e);
  if (!target) {
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  showDropPreview(target);
});
panesEl.addEventListener('dragleave', (e) => {
  if (!panesEl.contains(e.relatedTarget as Node | null)) {
    dropPreview.hidden = true;
  }
});
panesEl.addEventListener('drop', (e) => {
  const symbol = e.dataTransfer?.getData(SYMBOL_DRAG_TYPE);
  const target = dropTarget(e);
  dropPreview.hidden = true;
  if (!symbol || !target) {
    return;
  }
  e.preventDefault();
  dropSymbol(symbol, target.index, target.zone);
});

function dropSymbol(symbol: string, index: number, zone: DropZone) {
  const source = panes[index];
  const plan = planDrop(settings.layout, index, zone);
  if (!plan) {
    activate(source);
    selectSymbol(symbol);
    return;
  }
  const fresh = new Pane(panesEl, paneSettings({ ...structuredClone(source.settings), symbol, comparisons: [] }), host);
  applySharedOptions(fresh);
  if (settings.syncSymbol) {
    settings.syncSymbol = false;
    toast('Symbol sync turned off', 'Each chart now keeps its own symbol.');
  }
  rearrange(plan.layout, plan.slots.map((slot) => (slot === 'new' ? fresh : panes[slot])), fresh);
  void fresh.load();
}

function closePane(pane: Pane) {
  const index = panes.indexOf(pane);
  const plan = planClose(settings.layout, index);
  if (!plan) {
    return;
  }
  const before = { layout: settings.layout, order: [...panes] };
  const closedSettings = structuredClone(pane.settings);
  const wasActive = pane === active();
  pane.destroy();
  rearrange(plan.layout, plan.slots.map((slot) => before.order[slot as number]), wasActive ? undefined : active());
  undoToast(`Closed ${parseSymbol(closedSettings.symbol).ticker} chart`, () => {
    const survivors = before.order.filter((p) => p !== pane);
    if (survivors.length !== panes.length || survivors.some((p) => !panes.includes(p))) {
      return;
    }
    const restored = new Pane(panesEl, paneSettings(closedSettings), host);
    applySharedOptions(restored);
    void restored.load();
    rearrange(before.layout, before.order.map((p) => (p === pane ? restored : p)), restored);
  });
}

function rearrange(layout: Layout, order: Pane[], focus = order[0]) {
  panes = order;
  settings.panes = panes.map((p) => p.settings);
  settings.layout = layout;
  arrangePanes();
  activePane = null;
  activate(focus);
  persist();
}

function setLayout(layout: Layout) {
  settings.layout = layout;
  buildPanes();
}

function renderStatus() {
  const pane = active();
  const s = pane.status;
  const el = $('#status');
  // A stream stays connected over a closed market, but calling it "Live" beside "Closed" reads as a contradiction.
  const idle = s === 'open' && !!pane.sessions && marketState(pane.sessions, Date.now()).phase === 'closed';
  el.className = `status ${s}${idle ? ' idle' : ''}`;
  el.title = idle ? 'Connected. Prices update when trading resumes.' : 'Live data connection';
  el.querySelector('span')!.textContent = idle
    ? 'Connected'
    : s === 'open'
      ? 'Live'
      : s === 'connecting'
        ? 'Connecting'
        : s === 'unavailable'
          ? 'No data'
          : 'Offline';
}

const MARKET_LABELS = { open: 'Open', pre: 'Pre-market', post: 'After hours', closed: 'Closed' } as const;

// The open chart's latest trade: the day's change for the tab title and, on stocks, the extended-hours price.
let marketTicker: Ticker | null = null;
let titleClose = NaN;

// The symbol, its price and, as TradingView shows in its tab, an arrow and the change from the previous close.
function renderTitle() {
  const pane = active();
  if (!pane || !Number.isFinite(titleClose)) {
    return;
  }
  const price = formatPrice(titleClose, pricePrecision(titleClose));
  const t = marketTicker?.symbol === pane.symbol ? marketTicker : null;
  const previous = t ? t.price - t.change : NaN;
  const pct = previous > 0 ? (titleClose / previous - 1) * 100 : NaN;
  const change = Number.isFinite(pct) ? ` ${pct >= 0 ? '▲' : '▼'} ${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%` : '';
  document.title = `${parseSymbol(pane.symbol).ticker} ${price}${change} · tickr`;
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
  const { phase, changesAt, nextOpen } = marketState(sessions, now);
  const until = (t: number | null) => (t === null ? '' : formatDuration(Math.max(0, t - now)));
  const detail =
    phase === 'open' ? `closes in ${until(changesAt)}` : nextOpen !== null ? `opens in ${until(nextOpen)}` : '';
  el.className = `market ${phase}`;
  el.querySelector('span')!.textContent = detail ? `${MARKET_LABELS[phase]} · ${detail}` : MARKET_LABELS[phase];
  el.title =
    phase === 'pre' || phase === 'post'
      ? `Extended hours trading. ${phase === 'pre' ? 'Regular session opens' : 'Extended hours end'} in ${until(changesAt)}.`
      : `US market ${phase === 'open' ? 'open' : 'closed'}`;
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
setInterval(renderMarket, 30_000);

function renderUndo() {
  $<HTMLButtonElement>('#undo').disabled = !active().canUndo;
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
  renderTools('cursor');
  press($('#replay-btn'), pane.replay.active);
  watchlist.setActive(pane.symbol);
  const last = pane.chart.lastCandle();
  if (last) {
    host.onTitle(pane, last);
  }
}

function selectSymbol(symbol: string) {
  if (settings.syncSymbol) {
    for (const pane of panes) {
      pane.setSymbol(symbol);
    }
  } else {
    active().setSymbol(symbol);
  }
}

const INTERVAL_PRESETS: [string, Interval[]][] = [
  ['Seconds', ['1s', '5s', '10s', '15s', '30s']],
  ['Minutes', ['1m', '3m', '5m', '10m', '15m', '30m', '45m']],
  ['Hours', ['1h', '2h', '3h', '4h', '6h', '8h', '12h']],
  ['Days', ['1d', '2d', '3d', '1w', '2w', '1M', '3M', '6M', '12M']],
];
const intervalsEl = $('#intervals');
const byDuration = (a: Interval, b: Interval) => intervalMs(a) - intervalMs(b);

function setPaneInterval(pane: Pane, interval: Interval) {
  for (const p of settings.syncInterval ? panes : [pane]) {
    if (p.settings.interval !== interval) {
      p.setInterval(interval);
    }
  }
  renderIntervals();
}

function renderIntervals() {
  const current = active()?.settings.interval;
  const shown = [...new Set([...settings.favoriteIntervals, ...(current ? [current] : [])])].sort(byDuration);
  intervalsEl.replaceChildren(
    ...shown.map((iv) => {
      const b = document.createElement('button');
      b.textContent = intervalLabel(iv);
      b.title = intervalName(iv);
      b.dataset.interval = iv;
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

$('#interval-btn').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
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

async function askInterval(initial: string) {
  const pane = active();
  const answer = promptDialog(promptEl, 'Interval, e.g. 7m, 90s, 2h, 3D', initial);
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
  const text = await promptDialog(promptEl, 'Box size, or ATR to size it by the 14-bar ATR', String(current ?? 'ATR'));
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
  { label: 'Back up everything…', action: () => backUp() },
  { label: 'Restore from backup…', action: () => pickBackup() },
];

const serverAlerts = () => (alertSync.mode === 'server' ? alerts : undefined);

const backups = () =>
  import('./backup').catch(() => {
    loadFailed();
    return null;
  });

async function backUp() {
  const m = await backups();
  if (!m) {
    return;
  }
  const { backupFileName, createBackup } = m;
  try {
    const backup = createBackup(localStorage, serverAlerts(), Date.now(), paperClient.account);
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
    void Promise.all([file.text(), backups()])
      .then(([text, m]) => m && restore(m.parseBackup(text), true))
      .catch((e: unknown) => toast('Couldn’t restore', e instanceof Error ? e.message : String(e)));
  });
  input.click();
}

async function restore(backup: Backup, undoable: boolean) {
  const m = await backups();
  if (!m) {
    return;
  }
  const { applyBackup, createBackup } = m;
  try {
    applyBackup(localStorage, backup, undoable ? createBackup(localStorage, serverAlerts(), Date.now(), paperClient.account) : null);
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
  if (pending.alerts && alertSync.mode === 'server') {
    setAlerts(pending.alerts);
  }
  if (pending.paper && paperClient.available) {
    void paperClient.restore(pending.paper).catch((e: unknown) => toast('Couldn’t restore paper trading', e instanceof Error ? e.message : String(e)));
  }
  const when = pending.created ? new Date(pending.created).toLocaleString() : 'the backup';
  const title = `Restored from ${when}`;
  if (!pending.undoable) {
    return toast(title, '');
  }
  undoToast(title, async () => {
    const m = await backups();
    if (!m) {
      return;
    }
    try {
      const previous = m.undoBackup(localStorage);
      if (previous) {
        await restore(previous, false);
      }
    } catch {
      toast('Couldn’t undo', 'The browser’s storage isn’t available.');
    }
  });
}

$('#snapshot-btn').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 4, exportItems());
});

$('#layout-btn').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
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
    'separator',
    ...LAYOUT_ROWS.map(
      ([caption, list]): MenuItem => ({
        caption,
        choices: list.map((layout) => ({ value: layout, icon: layoutIcon(layout), title: LAYOUTS[layout].label })),
        selected: settings.layout,
        closes: true,
        pick: (layout) => setLayout(layout as Layout),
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
          for (const p of panes) {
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
        for (const p of panes) {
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
  templates = [...templates, { id: newId(), name, indicators: list.map(({ uid: _, ...rest }) => structuredClone(rest)) }];
  saveTemplates(templates);
}

function applyTemplate(template: IndicatorTemplate) {
  const pane = active();
  const before = pane.settings.indicators;
  pane.setIndicators(template.indicators.map((i) => ({ ...structuredClone(i), uid: newId() })));
  undoToast(`Applied ${template.name}`, () => {
    if (panes.includes(pane)) {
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

// A saved or edited script replaces its definition, so every chart showing it is rebuilt.
function rebuildScriptIndicators() {
  for (const p of panes) {
    p.setIndicators(p.settings.indicators);
  }
}

const usesScripts = (list: IndicatorInstance[]) => list.some((i) => i.id.startsWith('script:'));
let scriptsLoading: Promise<void> | null = null;

// Charts showing a script draw it once the engine is in; until then the script's place in the legend stays empty.
function loadScripts() {
  return (scriptsLoading ??= scripts
    .ensure()
    .then(() => {
      rebuildScriptIndicators();
      indicators.current?.refresh();
    })
    .catch(() => {
      scriptsLoading = null;
      loadFailed();
    }));
}

function openIndicators() {
  void loadScripts();
  void indicators.use((d) => d.open());
}

function deleteScript(script: UserScript) {
  const id = scriptIndicatorId(script.id);
  const before = panes.map((p) => [p, p.settings.indicators] as const);
  scripts.remove(script.id);
  for (const p of panes) {
    p.setIndicators(p.settings.indicators.filter((i) => i.id !== id));
  }
  indicators.current?.refresh();
  undoToast(`Deleted script ${script.name}`, () =>
    void scripts.restore(script).then(() => {
      for (const [p, list] of before) {
        if (panes.includes(p)) {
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
        for (const p of panes) {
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

$('#more-btn').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const pane = active();
  showContextMenu(r.right, r.bottom + 4, [
    { label: 'Draw…', action: () => openDrawSheet() },
    'separator',
    ...[...chartTypeEl.options].map((o) => ({
      label: o.text,
      checked: pane.settings.chartType === o.value,
      action: () => {
        pane.setChartType(o.value as ChartType);
        chartTypeEl.value = o.value;
      },
    })),
    'separator',
    { label: 'Compare symbol…', action: () => $('#compare-btn').click() },
    { label: 'Bar replay', checked: pane.replay.active, action: () => pane.toggleReplay() },
    'separator',
    ...exportItems(),
    'separator',
    { label: 'Dark theme', checked: settings.theme === 'dark', action: () => $('#theme-btn').click() },
    timeZoneRow(pane),
    ...installItems(),
  ]);
});

const indicatorSettings = lazy(async () => {
  const { IndicatorSettings } = await import('./ui/indicatorSettings');
  return new IndicatorSettings(
    $<HTMLDialogElement>('#ind-settings'),
    (inst) => active().setIndicators(active().settings.indicators.map((i) => (i.uid === inst.uid ? inst : i))),
    () => timeframesFor(intervalMs(active().settings.interval)),
  );
}, loadFailed);

const isOverlay = (inst: IndicatorInstance) => !!indicatorById(inst.id)?.overlay;

function updateIndicator(pane: Pane, uid: string, change: (inst: IndicatorInstance) => IndicatorInstance) {
  pane.setIndicators(pane.settings.indicators.map((i) => (i.uid === uid ? change(i) : i)));
}

function moveIndicator(pane: Pane, uid: string, dir: -1 | 1) {
  const list = [...pane.settings.indicators];
  const at = list.findIndex((i) => i.uid === uid);
  let to = at + dir;
  while (to >= 0 && to < list.length && isOverlay(list[to]) !== isOverlay(list[at])) {
    to += dir;
  }
  if (at < 0 || to < 0 || to >= list.length) {
    return;
  }
  [list[at], list[to]] = [list[to], list[at]];
  pane.setIndicators(list);
}

function removeIndicators(pane: Pane, uids: string[]) {
  const before = pane.settings.indicators;
  const removed = before.filter((i) => uids.includes(i.uid));
  if (removed.length === 0) {
    return;
  }
  const title = removed.length === 1 ? `Removed ${indicatorName(pane, removed[0].uid)}` : `Removed ${removed.length} indicators`;
  pane.setIndicators(before.filter((i) => !uids.includes(i.uid)));
  undoToast(title, () => {
    if (!panes.includes(pane)) {
      return;
    }
    const current = pane.settings.indicators;
    const kept = new Set(current.map((i) => i.uid));
    const restored = before.filter((i) => kept.has(i.uid) || uids.includes(i.uid)).map((i) => current.find((c) => c.uid === i.uid) ?? i);
    const added = current.filter((i) => !before.some((b) => b.uid === i.uid));
    pane.setIndicators([...restored, ...added]);
  });
}

function removeComparison(pane: Pane, id: string) {
  pane.removeComparison(id);
  undoToast(`Removed ${parseSymbol(id).ticker} comparison`, () => {
    if (panes.includes(pane)) {
      pane.addComparison(id);
    }
  });
}

function clearDrawings(pane: Pane) {
  const count = pane.chart.drawingCount();
  if (count === 0) {
    return;
  }
  pane.chart.clearDrawings();
  undoToast(`Removed ${count} drawing${count === 1 ? '' : 's'}`, () => {
    if (panes.includes(pane) && !pane.chart.hasDrawings()) {
      pane.chart.undo();
    }
  });
}

function indicatorName(pane: Pane, uid: string) {
  const inst = pane.settings.indicators.find((i) => i.uid === uid);
  const def = inst && indicatorById(inst.id);
  return inst && def ? def.label({ ...defaultParams(def), ...inst.params }) : 'indicator';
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
    { label: 'Duplicate', action: () => pane.setIndicators(withInstance(list, { ...structuredClone(inst), uid: newId() })) },
    def.overlay
      ? { label: 'Bring to front', disabled: last, action: () => moveIndicator(pane, uid, 1) }
      : { label: 'Move pane up', disabled: first, action: () => moveIndicator(pane, uid, -1) },
    def.overlay
      ? { label: 'Send to back', disabled: first, action: () => moveIndicator(pane, uid, -1) }
      : { label: 'Move pane down', disabled: last, action: () => moveIndicator(pane, uid, 1) },
    {
      label: 'Reset to defaults',
      action: () =>
        updateIndicator(pane, uid, (i) => ({ ...i, params: defaultParams(def), styles: undefined, levels: undefined, fills: undefined, hidden: false })),
    },
    ...studyAlertItems(pane, inst),
    'separator',
    { label: `Remove ${indicatorName(pane, uid)}`, danger: true, action: () => removeIndicators(pane, [uid]) },
  ];
}

// Indicator alerts. A draft starts from the chart the indicator is on: its interval and trading hours become the
// alert's bars. Overlays usually mean "price crosses the line", oscillators "the line crosses a level".
function studyDraft(pane: Pane, inst: IndicatorInstance): AlertStudy | null {
  const def = indicatorById(inst.id);
  // The alert service runs on the server, which has no futures data to compute these from.
  if (!def || def.derivative) {
    return null;
  }
  const params = { ...defaultParams(def), ...inst.params };
  const series = seriesOf(def, params).map((s) => s.label);
  if (series.length === 0) {
    return null;
  }
  const level = def.levels?.[def.levels.length - 1];
  // On a longer timeframe the alert checks that timeframe's bars, which are what the chart shows once they close.
  const timeframe = inst.timeframe && intervalMs(inst.timeframe) > intervalMs(pane.settings.interval) ? inst.timeframe : null;
  return {
    id: def.id,
    params,
    label: timeframe ? `${def.label(params)} · ${intervalLabel(timeframe)}` : def.label(params),
    series,
    subject: def.overlay ? -1 : 0,
    target: def.overlay ? 0 : -1,
    value: def.overlay ? undefined : (level ?? 0),
    interval: timeframe ?? pane.settings.interval,
    hours: pane.sessions ? (pane.settings.showExtendedHours ? 'extended' : 'regular') : undefined,
    onClose: true,
  };
}

function studyAlertItems(pane: Pane, inst: IndicatorInstance): MenuItem[] {
  const draft = studyDraft(pane, inst);
  if (!draft) {
    return [];
  }
  if (!inst.id.startsWith('script:')) {
    return [{ label: `Add alert on ${draft.label}…`, action: () => void createStudyAlert(pane, draft) }];
  }
  const source = scripts.sourceOf(inst.id.slice('script:'.length));
  const signals = indicatorById(inst.id)?.alerts;
  if (!source || !signals?.length) {
    return [];
  }
  const scriptDraft: AlertStudy = {
    ...draft,
    label: studyText(draft.label, 'Script'),
    series: draft.series.map((name) => studyText(name)),
    subject: signals[0].seriesIndex,
    target: -1,
    value: 0.5,
    script: hashScript(source),
  };
  const named = signals.map((s) => ({ ...s, title: studyText(s.title) }));
  return [{ label: `Add alert on ${draft.label}…`, action: () => void createStudyAlert(pane, scriptDraft, named) }];
}

async function createStudyAlert(pane: Pane, draft: AlertStudy, signals?: IndicatorAlert[]) {
  const alert = await alertDialog.use((d) => d.open(pane.symbol, draft.value ?? 0, undefined, undefined, draft, signals));
  if (!alert) {
    return;
  }
  setAlerts([...alerts, alert]);
  void ensureNotificationPermission().then(() => alertSync.enablePush());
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

interface ToolInfo {
  label: string;
  key: string;
  icon: string;
}

const TOOL_GROUPS: Record<ToolGroup, Partial<Record<Tool, ToolInfo>>> = {
  line: {
    trend: { label: 'Trend line', key: 'Alt+T', icon: '<path d="M2.5 13.5 13.5 2.5" /><circle cx="2.5" cy="13.5" r="1.5" /><circle cx="13.5" cy="2.5" r="1.5" />' },
    ray: { label: 'Ray', key: '', icon: '<path d="M3 13 14 2" /><circle cx="3" cy="13" r="1.5" /><path d="M10.5 2H14v3.5" />' },
    extended: { label: 'Extended line', key: '', icon: '<path d="M1 15 15 1" /><circle cx="5.5" cy="10.5" r="1.4" /><circle cx="10.5" cy="5.5" r="1.4" />' },
    arrow: { label: 'Arrow', key: 'Alt+W', icon: '<path d="M2.5 13.5 13 3" /><path d="M7.5 3H13v5.5" />' },
    channel: { label: 'Parallel channel', key: 'Alt+P', icon: '<path d="M1.5 11 11 3.5M5 14.5l9.5-7.5" /><circle cx="1.5" cy="11" r="1.2" /><circle cx="11" cy="3.5" r="1.2" />' },
    pitchfork: { label: 'Pitchfork', key: '', icon: '<circle cx="2.2" cy="9" r="1.3" /><path d="M3.5 9H6M6 4v10M6 4h8M6 9h8M6 14h8" />' },
    hline: { label: 'Horizontal line', key: 'Alt+H', icon: '<path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" />' },
    hray: { label: 'Horizontal ray', key: 'Alt+J', icon: '<path d="M4.5 8H15" /><circle cx="3" cy="8" r="1.5" />' },
    vline: { label: 'Vertical line', key: 'Alt+V', icon: '<path d="M8 1v14" /><circle cx="8" cy="8" r="1.5" />' },
  },
  shape: {
    rect: { label: 'Rectangle', key: 'Alt+B', icon: '<rect x="2.5" y="4" width="11" height="8" rx="1" />' },
    ellipse: { label: 'Ellipse', key: '', icon: '<ellipse cx="8" cy="8" rx="6" ry="4.2" />' },
    triangle: { label: 'Triangle', key: '', icon: '<path d="M8 3 14 13H2z" />' },
    brush: { label: 'Brush', key: '', icon: '<path d="M2 12.5c2-4 3.5 1.5 6-2s3.5-5.5 6-6.5" />' },
  },
  fib: {
    fib: {
      label: 'Fibonacci retracement',
      key: 'Alt+F',
      icon: '<path d="M2 3h12M2 6.5h12M2 9.5h12M2 13h12" /><path d="M3 13 13 3" stroke-dasharray="1.5 1.5" />',
    },
    fibext: {
      label: 'Trend-based Fibonacci extension',
      key: '',
      icon: '<path d="M6 2.5h8M6 5.5h8M6 8.5h8" /><path d="M1.5 14 4.5 9l3 4" stroke-dasharray="1.5 1.5" />',
    },
  },
  measure: {
    measure: { label: 'Measure (or Shift+drag)', key: 'Alt+M', icon: '<path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3" />' },
    pricerange: { label: 'Price range', key: '', icon: '<path d="M8 4v10M5.5 6.5 8 4l2.5 2.5M3 2h10M3 14h10" />' },
    daterange: { label: 'Date range', key: '', icon: '<path d="M4 8h10M11.5 5.5 14 8l-2.5 2.5M2 3v10M14 3v10" />' },
    vprofile: { label: 'Fixed range volume profile', key: '', icon: '<path d="M2 2v12M2 4h5M2 6.5h9M2 9h12M2 11.5h7" />' },
    avwap: { label: 'Anchored VWAP', key: '', icon: '<path d="M3 12c3-1 4-6.5 7-6.5s3 2 4 1.5" /><circle cx="2.4" cy="12.4" r="1.4" />' },
  },
  note: {
    text: { label: 'Text note', key: 'Alt+N', icon: '<path d="M3 3.5h10M8 3.5V13M6 13h4" />' },
    callout: { label: 'Callout', key: '', icon: '<path d="M2.5 3h11v7H7l-3.5 3.5V10h-1z" /><path d="M5 5.5h6M5 7.7h4" />' },
  },
};
const GROUPS = Object.keys(TOOL_GROUPS) as ToolGroup[];
const groupOf = (tool: Tool) => GROUPS.find((g) => tool in TOOL_GROUPS[g]);
const toolInfo = (tool: Tool) => {
  const group = groupOf(tool);
  return group ? TOOL_GROUPS[group][tool] : undefined;
};
const toolIcon = (tool: Tool) => {
  const icon = toolInfo(tool)?.icon;
  if (icon) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true">${icon}</svg>`;
  }
  return document.querySelector(`#tools [data-tool="${tool}"] svg`)?.outerHTML ?? '';
};
const SHORTCUTS: Record<string, Tool> = {
  KeyT: 'trend',
  KeyH: 'hline',
  KeyJ: 'hray',
  KeyV: 'vline',
  KeyF: 'fib',
  KeyB: 'rect',
  KeyM: 'measure',
  KeyN: 'text',
  KeyW: 'arrow',
  KeyP: 'channel',
  KeyL: 'long',
  KeyK: 'short',
};

const toolsEl = $('#tools');
for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
  b.addEventListener('click', () => selectTool(b.dataset.tool as Tool));
}
function selectTool(tool: Tool) {
  if (tool !== 'cursor' && settings.drawingsHidden) {
    setDrawingsVisible(true);
  }
  const group = groupOf(tool);
  if (group && settings.groupTools[group] !== tool) {
    settings.groupTools[group] = tool;
    persist();
  }
  active().chart.setTool(tool);
}
function renderTools(activeTool: Tool) {
  for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-group]')) {
    const tool = settings.groupTools[b.dataset.group as ToolGroup];
    const info = toolInfo(tool);
    if (!info) {
      continue;
    }
    b.dataset.tool = tool;
    b.title = info.key ? `${info.label} (${info.key})` : info.label;
    b.innerHTML = toolIcon(tool);
  }
  for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    press(b, b.dataset.tool === activeTool);
  }
}
for (const pick of toolsEl.querySelectorAll<HTMLButtonElement>('[data-pick]')) {
  pick.addEventListener('click', () => {
    const r = pick.getBoundingClientRect();
    const tools = TOOL_GROUPS[pick.dataset.pick as ToolGroup];
    showContextMenu(
      r.right + 6,
      r.top - 22,
      (Object.keys(tools) as Tool[]).map((tool) => ({
        label: tools[tool]!.label,
        hint: tools[tool]!.key,
        action: () => selectTool(tool),
      })),
    );
  });
}
// Phone drawing: the rail is hidden on small screens, so its essentials live in a bottom sheet.
const DRAW_SHEET_TOOLS: [Tool, string][] = [
  ['hline', 'Horizontal line'],
  ['trend', 'Trend line'],
  ['ray', 'Ray'],
  ['hray', 'Horizontal ray'],
  ['fib', 'Fib retracement'],
  ['long', 'Long position'],
  ['short', 'Short position'],
  ['text', 'Text'],
  ['callout', 'Callout'],
];
const drawSheet = $<HTMLDialogElement>('#draw-sheet');
drawSheet.querySelector('.draw-tools')!.replaceChildren(
  ...DRAW_SHEET_TOOLS.map(([tool, label]) => {
    const button = document.createElement('button');
    button.className = 'draw-tool';
    button.dataset.tool = tool;
    button.innerHTML = `${toolIcon(tool)}<span></span>`;
    button.querySelector('span')!.textContent = label;
    return button;
  }),
);
drawSheet.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const tool = target.closest<HTMLElement>('[data-tool]')?.dataset.tool as Tool | undefined;
  const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
  if (target === drawSheet || act === 'close') {
    drawSheet.close();
  } else if (tool) {
    drawSheet.close();
    selectTool(tool);
  } else if (act === 'alert') {
    drawSheet.close();
    void createAlert();
  } else if (act === 'clear') {
    drawSheet.close();
    clearDrawings(active());
  }
});
function openDrawSheet() {
  drawSheet.showModal();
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
  for (const p of panes) {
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
  for (const p of panes) {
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
  settings.drawingStyles = { ...settings.drawingStyles, [current.kind]: { ...settings.drawingStyles[current.kind], ...patch } };
  persist();
  for (const p of panes) {
    p.chart.setDrawingDefaults(settings.drawingStyles);
  }
}

function drawingMenu(pane: Pane, d: Drawing): MenuItem[] {
  const { chart } = pane;
  const items: MenuItem[] = [];
  if (isNote(d) && !d.locked) {
    items.push({ label: 'Edit text…', action: () => chart.editText(d.id) });
  }
  if (isPosition(d)) {
    items.push(
      { label: 'Position size…', action: () => void sizePosition(pane, d.id) },
      { label: `Flip to ${d.kind === 'long' ? 'short' : 'long'}`, action: () => chart.updateDrawing(d.id, (x) => (isPosition(x) ? flipPosition(x) : x)) },
      'separator',
    );
  }
  items.push(
    { label: 'Clone', action: () => chart.cloneDrawing(d.id) },
    { label: d.locked ? 'Unlock' : 'Lock', action: () => chart.updateDrawing(d.id, (x) => ({ ...x, locked: !x.locked || undefined })) },
  );
  if (styleable(d.kind)) {
    const style = d.style ?? {};
    items.push('separator');
    if (d.kind !== 'fib') {
      items.push({
        caption: 'Color',
        choices: DRAWING_COLORS.map((color) => ({ value: color, color })),
        selected: style.color,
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
    const existing = alerts.find((a) => a.symbol === pane.symbol && a.line?.drawingId === d.id && a.line.part === target.part);
    const on = targets.length > 1 ? ` on ${target.label}` : '';
    items.push({
      label: existing ? `Edit alert${on}…` : `Add alert${on}…`,
      action: () => (existing ? void editAlert(existing.id) : void createLineAlert(pane, d, target)),
    });
  }
  items.push('separator', { label: 'Delete drawing', hint: 'Del', danger: true, action: () => chart.deleteDrawing(d.id) });
  return items;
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

async function createLineAlert(pane: Pane, d: Drawing, target: AlertTarget) {
  const line = lineFrom(pane, d, target);
  const draft: Alert = { id: '', symbol: pane.symbol, condition: 'cross', price: 1, repeat: false, active: true, created: 0, line };
  const alert = await alertDialog.use((d) => d.open(pane.symbol, alertSync.levelOf(draft), undefined, line));
  if (!alert) {
    return;
  }
  setAlerts([...alerts, alert]);
  void ensureNotificationPermission().then(() => alertSync.enablePush());
}

// Line alerts follow their drawing: moving or reshaping it moves the alert's line with it.
function followDrawings(symbol: string, drawings: Drawing[]) {
  const byId = new Map(drawings.map((d) => [d.id, d]));
  let changed = false;
  const next = alerts.map((a) => {
    const d = a.symbol === symbol && a.line?.drawingId ? byId.get(a.line.drawingId) : undefined;
    const target = d && a.line ? targetOf(d, a.line.part) : undefined;
    if (!target || !a.line) {
      return a;
    }
    const s = target.shape;
    const l = a.line;
    if (l.t1 === s.t1 && l.p1 === s.p1 && l.t2 === s.t2 && l.p2 === s.p2 && l.offset === s.offset && l.reach === s.reach) {
      return a;
    }
    changed = true;
    return { ...a, line: { ...l, ...s, offset: s.offset } };
  });
  if (changed) {
    setAlerts(next);
  }
}

function applyFont() {
  const inter = settings.typeface === 'inter';
  document.documentElement.dataset.font = settings.typeface;
  setFontFamily(inter ? `Inter, ${SYSTEM_FONTS}` : SYSTEM_FONTS);
  for (const p of panes) {
    p.chart.refreshFonts();
  }
  // Canvases draw with whatever is loaded; once Inter arrives they're drawn again with it.
  if (inter) {
    void document.fonts?.load('11px Inter').then(() => panes.forEach((p) => p.chart.refreshFonts()), () => {});
  }
}

const fontItem = (): MenuItem => ({
  label: 'Font',
  submenu: () =>
    (
      [
        ['system', 'System font'],
        ['inter', 'Inter'],
      ] as const
    ).map(([font, label]) => ({
      label,
      checked: settings.typeface === font,
      action: () => {
        settings.typeface = font;
        persist();
        applyFont();
      },
    })),
});

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  for (const p of panes) {
    p.chart.setTheme(settings.theme === 'dark' ? darkTheme : lightTheme);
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
      onConnect: () => void connectStocks.use((d) => d.open()),
    }),
  loadFailed,
);
// Search loads with the first use; until then it counts as open, so letters typed meanwhile don't each open it.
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
$('#symbol-btn').addEventListener('click', () => search.open(selectSymbol));

const connectStocks = lazy(async () => {
  const { ConnectStocksDialog } = await import('./ui/connectStocks');
  return new ConnectStocksDialog(
    $<HTMLDialogElement>('#connect-stocks'),
    (keyId, secret) => stocks.connect(keyId, secret),
    () => {
      toast('US stocks connected', 'Reloading with live stock data…');
      setTimeout(() => location.reload(), 800);
    },
  );
}, loadFailed);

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

const listAlerts = new ListAlerts(() => renderAlerts());
const ruleEditor = lazy(async () => new (await import('./ui/ruleEditor')).RuleEditor(), loadFailed);

async function changeListAlerts(next: ListAlert[]) {
  await listAlerts.set(next).catch((e: unknown) => toast('Couldn’t save the alert', e instanceof Error ? e.message : String(e)));
}

// New or edited alert on a watchlist, built in the screener's rule editor with a timeframe.
async function editListAlert(listId: string, existing?: ListAlert) {
  const list = settings.watchlists.find((l) => l.id === listId);
  if (!listAlerts.available) {
    toast('Watchlist alerts need the tickr server', 'They are checked there, so they fire with the browser closed.');
    return;
  }
  const result = await ruleEditor.use((e) => e.editAlert(existing?.rule ?? null, existing?.interval ?? '1d', list?.name ?? existing?.listName ?? 'list'));
  if (!result) {
    return;
  }
  const alert: ListAlert = {
    id: existing?.id ?? newId(),
    listId,
    listName: (list?.name ?? existing?.listName ?? 'List').slice(0, 60),
    symbols: list ? [...list.symbols] : (existing?.symbols ?? []),
    rule: result.rule,
    interval: result.interval,
    active: true,
    created: existing?.created ?? Date.now(),
  };
  await changeListAlerts(existing ? listAlerts.list.map((a) => (a.id === alert.id ? alert : a)) : [...listAlerts.list, alert]);
}

const watchlist = new Watchlist($('#watchlist'), feed, {
  lists: settings.watchlists,
  activeId: settings.activeWatchlist,
  onSelect: (symbol) => {
    selectSymbol(symbol);
    if (phone.matches) {
      setSidebar(false);
    }
  },
  onChange: (lists, activeId) => {
    settings.watchlists = lists;
    settings.activeWatchlist = activeId;
    persist();
    listAlerts.follow(lists);
  },
  alertOnList: (list) => void editListAlert(list.id),
  prefetch: (symbol) => active().prefetch(symbol),
  pickSymbol: (onPick) => search.open(onPick),
  prompt: (title, initial) => promptDialog(promptEl, title, initial),
  undo: undoToast,
});

const screener = lazy(async () => {
  const { Screener } = await import('./ui/screener');
  return new Screener($('#screener'), {
    start: (market, onRows, onState) => feed.screen?.(market, onRows, onState) ?? null,
    onSelect: (symbol) => {
      selectSymbol(symbol);
      if (phone.matches) {
        setSidebar(false);
      }
    },
    watchlistMenu: (s) => [watchlist.menuFor(s), watchlist.flagMenu(s)],
    candles: (symbol, interval, limit) => feed.fetchCandles(symbol, interval, { limit, background: true, regularHours: true }),
    openHeatmap,
  });
}, loadFailed);

const heatmap = lazy(
  async () =>
    new (await import('./ui/heatmap')).HeatmapDialog({
      start: (market, onRows, onState) => feed.screen?.(market, onRows, onState) ?? null,
      onSelect: selectSymbol,
    }),
  loadFailed,
);

function openHeatmap(market: ScreenerMarket) {
  void heatmap.use((d) => d.open(market));
}

// The heatmap of the chart's own market: stocks, perpetuals or crypto spot.
function marketOf(symbol: string): ScreenerMarket {
  const { market, ticker } = parseSymbol(symbol);
  return market === 'us' ? 'us' : market === 'crypto' && isPerpetual(ticker) ? 'perps' : 'crypto';
}

const DRAWING_NAMES: Partial<Record<Tool, string>> = { long: 'Long position', short: 'Short position' };

// Where a drawing starts, so two of the same kind can be told apart.
function drawingStart(d: Drawing): number | null {
  if ('t1' in d) {
    return d.t1;
  }
  if (isPosition(d)) {
    return d.start;
  }
  if (d.kind === 'brush') {
    return d.points[0] ?? null;
  }
  if (isNote(d)) {
    return d.t;
  }
  return 'time' in d ? d.time : null;
}

function drawingDetail(pane: Pane, d: Drawing) {
  if (isNote(d)) {
    return d.text.split('\n')[0];
  }
  const price = (p: number) => formatPrice(p, pricePrecision(p));
  if (d.kind === 'hline') {
    return price(d.price);
  }
  const start = drawingStart(d);
  const when = start === null ? '' : pane.describeTime(start);
  if (d.kind === 'hray') {
    return `${price(d.price)} · ${when}`;
  }
  if (isPosition(d)) {
    return `Entry ${price(d.entry)} · ${when}`;
  }
  return when;
}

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
    onDrawing: (id, act) => {
      const { chart } = active();
      if (act === 'select') {
        chart.selectDrawing(id);
      } else if (act === 'remove') {
        chart.deleteDrawing(id);
      } else if (act === 'toggle') {
        chart.updateDrawing(id, (d) => ({ ...d, hidden: !d.hidden || undefined }));
      } else {
        chart.updateDrawing(id, (d) => ({ ...d, locked: !d.locked || undefined }));
      }
    },
    onRemoveDrawings: () => clearDrawings(active()),
    onShowDrawings: () => setDrawingsVisible(true),
  });
}, loadFailed);

const dataWindow = lazy(async () => new (await import('./ui/dataWindow')).DataWindowPanel($('#data-window')), loadFailed);
const dataWindowEl = $('#data-window');
let dataWindowFrame = 0;

// Coalesced to one update per frame: the crosshair and live ticks can both ask many times a frame.
function scheduleDataWindow() {
  if (dataWindowFrame || !dataWindow.current || dataWindowEl.hidden) {
    return;
  }
  dataWindowFrame = requestAnimationFrame(() => {
    dataWindowFrame = 0;
    const pane = activePane;
    if (pane) {
      dataWindow.current?.render(parseSymbol(pane.symbol).ticker, pane.chart.dataWindow());
    }
  });
}

function refreshObjects() {
  const tree = objectTree.current;
  const pane = activePane;
  if (!tree || !pane) {
    return;
  }
  tree.render({
    indicators: pane.settings.indicators.map((i) => ({
      uid: i.uid,
      label: `${indicatorById(i.id)?.label(i.params) ?? i.id}${i.timeframe ? ` · ${intervalLabel(i.timeframe)}` : ''}`,
      hidden: !!i.hidden,
    })),
    drawings: pane.chart.listDrawings().map((d) => ({
      id: d.id,
      label: toolInfo(d.kind)?.label ?? DRAWING_NAMES[d.kind] ?? d.kind,
      detail: drawingDetail(pane, d),
      icon: toolIcon(d.kind),
      hidden: !!d.hidden,
      locked: !!d.locked,
    })),
    selected: pane.chart.selectedDrawing,
    drawingsHidden: settings.drawingsHidden,
  });
}

const paperClient = new PaperClient(() => {
  paperPanel.current?.update();
  syncTradeLines();
});

const paperPanel = lazy(async () => {
  const { PaperPanel } = await import('./ui/paperPanel');
  return new PaperPanel($('#trade'), {
    client: paperClient,
    symbol: () => active().symbol,
    chartPrice: () => active().chart.lastCandle()?.close,
    watch: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    onSelect: (symbol) => selectSymbol(symbol),
    prompt: (title, initial) => promptDialog(promptEl, title, initial),
  });
}, loadFailed);

const infoPanel = lazy(async () => {
  const { InfoPanel } = await import('./ui/infoPanel');
  return new InfoPanel($('#info'), {
    symbol: () => active().symbol,
    chartPrice: () => active().chart.lastCandle()?.close,
    watch: (symbols, onTick) => feed.subscribeTickers(symbols, onTick),
    news: (symbol) => feed.fetchNews?.(symbol) ?? Promise.resolve([]),
  });
}, loadFailed);

function tradeLines(symbol: string): TradeLine[] {
  const account = paperClient.account;
  if (!account) {
    return [];
  }
  const qty = (q: number) => String(Number(Math.abs(q).toPrecision(8)));
  const lines: TradeLine[] = [];
  for (const p of account.positions) {
    if (p.symbol === symbol) {
      lines.push({ price: p.avgPrice, label: `${p.qty > 0 ? 'Long' : 'Short'} ${qty(p.qty)}`, tone: p.qty > 0 ? 'up' : 'down' });
    }
  }
  for (const o of account.orders) {
    if (o.symbol !== symbol || o.price === undefined) {
      continue;
    }
    if (o.reduceOnly) {
      lines.push({ id: o.id, price: o.price, label: `${o.type === 'limit' ? 'Take profit' : 'Stop loss'} ${qty(o.qty)}`, tone: o.type === 'limit' ? 'up' : 'down' });
    } else {
      lines.push({ id: o.id, price: o.price, label: `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type} ${qty(o.qty)}`, tone: 'order' });
    }
  }
  return lines;
}

function syncTradeLines() {
  for (const p of panes) {
    p.chart.setTradeLines(tradeLines(p.symbol));
  }
}

const alertSync = new AlertSync(feed, {
  onChange: (list, log) => {
    alerts = list;
    alertLog = log;
    renderAlerts();
    syncAlertLines();
  },
  onFire: (event) => notifyFired(event),
  onError: (message) => toast('Alerts', message),
  onValues: () => renderAlerts(),
  scriptSource: (hash) => scripts.sourceByHash(hash),
});
let alerts: Alert[] = alertSync.alerts;
let alertLog: AlertEvent[] = alertSync.log;
const alertDialog = lazy(
  async () => new (await import('./ui/alertDialog')).AlertDialog($<HTMLDialogElement>('#alert-dialog')),
  loadFailed,
);
const notifiersDialog = lazy(
  async () => new (await import('./ui/notifiersDialog')).NotifiersDialog($<HTMLDialogElement>('#notifiers')),
  loadFailed,
);
const strategyReport = lazy(
  async () =>
    new (await import('./ui/strategyReport')).StrategyReportDialog($<HTMLDialogElement>('#strategy-report')),
  loadFailed,
);
const alertsPanel = lazy(
  async () =>
    new (await import('./ui/alertsPanel')).AlertsPanel($('.side-pane[data-pane=alerts]'), {
      levelOf: (a) => alertSync.levelOf(a),
      onOpen: selectSymbol,
      onToggle: (id) => toggleAlert(id),
      onEdit: (id) => void editAlert(id),
      onDelete: (id) => deleteAlert(id),
      onNew: () => void createAlert(),
      onNotify: () => void notifiersDialog.use((d) => d.open()),
      onClearLog: () => alertSync.clearLog(),
      onListToggle: (id) => void changeListAlerts(listAlerts.list.map((a) => (a.id === id ? { ...a, active: !a.active } : a))),
      onListEdit: (id) => {
        const a = listAlerts.list.find((x) => x.id === id);
        if (a) {
          void editListAlert(a.listId, a);
        }
      },
      onListDelete: (id) => {
        const removed = listAlerts.list.find((a) => a.id === id);
        if (!removed) {
          return;
        }
        void changeListAlerts(listAlerts.list.filter((a) => a.id !== id));
        undoToast(`Deleted the alert on ${removed.listName}`, () => void changeListAlerts([...listAlerts.list, removed]));
      },
    }),
  loadFailed,
);

function syncAlertLines() {
  for (const p of panes) {
    p.chart.setAlertLines(host.alertLines(p.symbol));
    p.chart.setAlertBells(alertBells(p.symbol));
  }
}

function alertBells(symbol: string) {
  const bells = new Map<string, AlertBell>();
  for (const a of alerts) {
    const id = a.symbol === symbol ? a.line?.drawingId : undefined;
    if (!id || !a.line) {
      continue;
    }
    if (bells.get(id)?.active && !a.active) {
      continue;
    }
    const subject = a.line.label;
    bells.set(id, {
      active: a.active,
      title: `Alert: ${CONDITIONS[a.condition]} ${subject}${a.active ? '' : ' (paused)'}. Click to edit.`,
      price: a.line.part && a.line.p1 === a.line.p2 ? a.line.p1 : undefined,
    });
  }
  return bells;
}

// Account size and risk % size a position; an account size of 0 clears the sizing.
async function sizePosition(pane: Pane, id: string) {
  const d = pane.chart.getDrawing(id);
  if (!d || !isPosition(d)) {
    return;
  }
  const account = await promptDialog(promptEl, 'Account size (0 to clear)', d.account ? String(d.account) : '');
  if (account === null) {
    return;
  }
  const risk = await promptDialog(promptEl, 'Risk per trade (%)', String(d.risk ?? 1));
  if (risk === null) {
    return;
  }
  const number = (text: string | null) => {
    const n = Number(text?.replace(/[,%\s]/g, ''));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  pane.chart.updateDrawing(id, (x) => (isPosition(x) ? { ...x, account: number(account), risk: number(risk) } : x));
}

function renderAlerts() {
  alertsPanel.current?.render(alerts, alertLog, listAlerts.list);
  const count = alerts.filter((a) => a.active).length + listAlerts.list.filter((a) => a.active).length;
  $('.al-count').textContent = count ? String(count) : '';
}

const setAlerts = (next: Alert[]) => alertSync.set(next);
const updateAlert = (id: string, change: (a: Alert) => Alert) => setAlerts(alerts.map((a) => (a.id === id ? change(a) : a)));
const toggleAlert = (id: string) => updateAlert(id, (a) => ({ ...a, active: !a.active, fired: a.active ? a.fired : undefined }));
function deleteAlert(id: string) {
  const removed = alerts.find((a) => a.id === id);
  if (!removed) {
    return;
  }
  setAlerts(alerts.filter((a) => a.id !== id));
  const price = formatPrice(removed.price, pricePrecision(removed.price));
  undoToast(`Deleted ${parseSymbol(removed.symbol).ticker} alert at ${price}`, () => {
    if (!alerts.some((a) => a.id === id)) {
      setAlerts([...alerts, removed]);
    }
  });
}

async function createAlert(price = active().chart.lastCandle()?.close) {
  if (price === undefined) {
    return;
  }
  const alert = await alertDialog.use((d) => d.open(active().symbol, price));
  if (!alert) {
    return;
  }
  setAlerts([...alerts, alert]);
  void ensureNotificationPermission().then(() => alertSync.enablePush());
}

async function editAlert(id: string) {
  const existing = alerts.find((a) => a.id === id);
  if (!existing) {
    return;
  }
  const alert = await alertDialog.use((d) => d.open(existing.symbol, existing.price, existing));
  if (alert) {
    updateAlert(id, () => alert);
  }
}

function notifyFired(event: AlertEvent) {
  const body = event.message ?? `Price ${formatPrice(event.price, pricePrecision(event.price))}`;
  const open = () => selectSymbol(event.symbol);
  toast(event.text, body, open);
  if (!alertSync.pushActive) {
    desktopNotify(event.text, body, open);
  }
  chime();
}

navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; symbol?: string }>) => {
  if (e.data?.type === 'open-symbol' && e.data.symbol) {
    selectSymbol(e.data.symbol);
  }
});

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
      void alertsPanel.use((p) => p.render(alerts, alertLog, listAlerts.list));
    }
    if (tab.dataset.pane === 'screen') {
      void screener.use(() => {});
    }
    if (tab.dataset.pane === 'objects') {
      void objectTree.use(() => refreshObjects());
    }
    if (tab.dataset.pane === 'data') {
      void dataWindow.use(() => scheduleDataWindow());
    }
    if (tab.dataset.pane === 'trade') {
      void paperPanel.use((p) => p.update());
    }
    if (tab.dataset.pane === 'info') {
      void infoPanel.use((p) => p.update());
    }
  });
}

let sheetOpen = false;

function applySidebar() {
  const open = phone.matches ? sheetOpen : settings.sidebar;
  document.body.classList.toggle('no-sidebar', !open);
  press($('#sidebar-btn'), open);
}
function setSidebar(open: boolean) {
  if (phone.matches) {
    sheetOpen = open;
  } else {
    settings.sidebar = open;
    persist();
  }
  applySidebar();
}
$('#sidebar-btn').addEventListener('click', () => setSidebar(document.body.classList.contains('no-sidebar')));

const SIDEBAR_MIN = 280;
// The chart keeps at least this much room however wide the watchlist is dragged.
const CHART_MIN = 360;
const sidebarEl = $('#watchlist');
const sidebarHandle = $('.side-resize');
const clampSidebar = (w: number) => Math.round(Math.max(SIDEBAR_MIN, Math.min(w, window.innerWidth - CHART_MIN)));

function applySidebarWidth() {
  const width = clampSidebar(settings.sidebarWidth);
  sidebarEl.style.setProperty('--sidebar-width', `${width}px`);
  sidebarHandle.setAttribute('aria-valuenow', String(width));
}

function setSidebarWidth(width: number, save: boolean) {
  settings.sidebarWidth = clampSidebar(width);
  applySidebarWidth();
  if (save) {
    persist();
  }
}

sidebarHandle.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) {
    return;
  }
  e.preventDefault();
  const startX = e.clientX;
  const startWidth = sidebarEl.getBoundingClientRect().width;
  sidebarHandle.setPointerCapture(e.pointerId);
  sidebarHandle.classList.add('dragging');
  document.body.classList.add('resizing-sidebar');
  const move = (m: PointerEvent) => setSidebarWidth(startWidth + startX - m.clientX, false);
  const end = () => {
    sidebarHandle.removeEventListener('pointermove', move);
    sidebarHandle.classList.remove('dragging');
    document.body.classList.remove('resizing-sidebar');
    persist();
  };
  sidebarHandle.addEventListener('pointermove', move);
  sidebarHandle.addEventListener('lostpointercapture', end, { once: true });
});
sidebarHandle.addEventListener('dblclick', () => setSidebarWidth(SIDEBAR_WIDTH, true));
sidebarHandle.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 50 : 10;
  if (e.key === 'ArrowLeft') {
    setSidebarWidth(settings.sidebarWidth + step, true);
  } else if (e.key === 'ArrowRight') {
    setSidebarWidth(settings.sidebarWidth - step, true);
  } else {
    return;
  }
  e.preventDefault();
});
window.addEventListener('resize', applySidebarWidth);
const saveOpenCharts = () => {
  const at = Date.now();
  const charts = panes.map((p) => p.openChart()).filter((c) => c !== null);
  void saveCharts(new Map(charts.map(([key, candles]) => [key, { candles, at }])));
};
// Storage writes started while a page unloads are dropped, so a reload or closed tab finds what was saved while the
// page was still open: every little while, and when it goes into the background.
setInterval(saveOpenCharts, SAVE_CHARTS_MS);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    saveOpenCharts();
  }
});
applySidebarWidth();
$('#sheet-close').addEventListener('click', () => setSidebar(false));
phone.addEventListener('change', applySidebar);

const resetViewItem = (pane: Pane): MenuItem => ({ label: 'Reset chart view', hint: 'Alt+R', action: () => pane.chart.resetView() });

function showChartMenu(pane: Pane, info: ChartContextInfo) {
  const { chart } = pane;
  const items: MenuItem[] = [resetViewItem(pane), 'separator'];
  const { drawingId, indicatorUid, price, alertId } = info;
  const alert = alertId && alerts.find((a) => a.id === alertId);
  if (alert) {
    items.push(
      { label: 'Edit alert…', action: () => void editAlert(alert.id) },
      { label: alert.active ? 'Pause alert' : 'Resume alert', action: () => toggleAlert(alert.id) },
      { label: 'Delete alert', danger: true, action: () => deleteAlert(alert.id) },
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
    const toggle = (m: 'log' | 'percent') => chart.setScaleMode(mode === m ? 'linear' : m);
    items.push(
      { label: 'Auto-scale price', action: () => chart.autoScale() },
      { label: 'Logarithmic scale', checked: mode === 'log', action: () => toggle('log') },
      { label: 'Percent scale', checked: mode === 'percent', action: () => toggle('percent') },
      'separator',
    );
  }
  if (price !== undefined) {
    const text = formatPrice(price, info.precision);
    if (info.mainPane) {
      items.push(
        { label: `Add alert at ${text}`, hint: 'Alt+A', action: () => void createAlert(price) },
        { label: `Add horizontal line at ${text}`, action: () => chart.addHorizontalLine(price) },
      );
    }
    items.push({ label: `Copy price ${text}`, action: () => copyText(text.replace(/,/g, '')) }, 'separator');
  }
  items.push({ label: 'Indicators…', hint: '/', action: () => openIndicators() });
  items.push({ label: 'Seasonals…', action: () => openSeasonals(pane) });
  items.push(timeZoneRow(pane));
  if (pane.extendedHoursApplies) {
    const on = pane.settings.showExtendedHours;
    items.push({ label: 'Extended hours', checked: on, action: () => pane.setExtendedHours(!on) });
  }
  items.push({
    label: 'Countdown to bar close',
    checked: settings.countdown,
    action: () => {
      settings.countdown = !settings.countdown;
      persist();
      for (const p of panes) {
        p.setCountdown(settings.countdown);
      }
    },
  });
  if (parseSymbol(pane.symbol).market === 'crypto') {
    items.push({
      label: 'Order book heatmap',
      checked: settings.orderBook,
      action: () => {
        settings.orderBook = !settings.orderBook;
        persist();
        for (const p of panes) {
          p.setOrderBookShown(settings.orderBook);
        }
      },
    });
  }
  if (isPerpetual(parseSymbol(pane.symbol).ticker)) {
    items.push({
      label: 'Liquidations',
      checked: settings.liquidations,
      action: () => {
        settings.liquidations = !settings.liquidations;
        persist();
        for (const p of panes) {
          p.setLiquidationsShown(settings.liquidations);
        }
      },
    });
  }
  if (parseSymbol(pane.symbol).market === 'us') {
    items.push({
      label: 'Earnings, dividends and splits',
      checked: settings.events,
      action: () => {
        settings.events = !settings.events;
        persist();
        for (const p of panes) {
          p.setEventsShown(settings.events);
        }
      },
    });
  }
  items.push(fontItem());
  if (panes.length > 1) {
    items.push({ label: 'Close chart', action: () => closePane(pane) });
  }
  items.push({ label: 'Command palette…', hint: 'Ctrl+K', action: () => void palette.use((p) => p.open()) });
  items.push({ label: 'Keyboard shortcuts', hint: '?', action: () => shortcutsEl.showModal() });
  items.push(...installItems());
  items.push(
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
    { label: 'Remove all drawings', danger: true, disabled: !chart.hasDrawings(), action: () => clearDrawings(pane) },
    {
      label: 'Remove all indicators',
      danger: true,
      disabled: !pane.settings.indicators.length,
      action: () => removeIndicators(pane, pane.settings.indicators.map((i) => i.uid)),
    },
  );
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
  for (const group of GROUPS) {
    for (const [tool, info] of Object.entries(TOOL_GROUPS[group]) as [Tool, ToolInfo][]) {
      add('Draw', info.label, () => selectTool(tool), info.key);
    }
  }
  add('Draw', 'Long position', () => selectTool('long'), 'Alt+L');
  add('Draw', 'Short position', () => selectTool('short'), 'Alt+K');
  for (const l of savedLayouts) {
    add('Layout', `Open ${l.name}`, () => openLayout(l));
  }
  for (const [, list] of LAYOUT_ROWS) {
    for (const layout of list) {
      add('Layout', LAYOUTS[layout].label, () => setLayout(layout));
    }
  }
  const tab = (name: string, pane: string) =>
    add('Show', name, () => {
      setSidebar(true);
      document.querySelector<HTMLElement>(`.side-tabs [data-pane=${pane}]`)?.click();
    });
  tab('Watchlist', 'watch');
  tab('Alerts', 'alerts');
  tab('Screener', 'screen');
  add('Show', 'Market heatmap', () => openHeatmap(marketOf(pane.symbol)), undefined, 'crypto stocks perps treemap');
  tab('Objects on the chart', 'objects');
  tab('Data window', 'data');
  tab('Paper trading', 'trade');
  tab('Symbol info and fundamentals', 'info');
  add('Alerts', 'New alert', () => void createAlert(), 'Alt+A');
  add('Alerts', 'Send alerts to Telegram, Discord, ntfy…', () => void notifiersDialog.use((d) => d.open()));
  add('Chart', 'Indicators…', () => openIndicators(), '/');
  add('Chart', 'Compare symbol…', () => search.open((id) => pane.addComparison(id)));
  add('Chart', 'Seasonals', () => openSeasonals(pane), undefined, 'yearly seasonality');
  add('Chart', pane.replay.active ? 'Stop bar replay' : 'Bar replay', () => pane.toggleReplay());
  add('Chart', 'Reset chart view', () => pane.chart.resetView(), 'Alt+R');
  add('Chart', settings.drawingsHidden ? 'Show all drawings' : 'Hide all drawings', () => setDrawingsVisible(settings.drawingsHidden));
  add('Chart', 'Remove all drawings', () => clearDrawings(pane));
  add('Chart', 'Download chart image', () => snapshot('download'), 'Alt+S');
  add('Chart', 'Copy chart image', () => snapshot('clipboard'));
  add('Chart', 'Export chart data (CSV)', () => pane.exportCsv());
  add('App', settings.theme === 'dark' ? 'Light theme' : 'Dark theme', () => $('#theme-btn').click(), undefined, 'theme');
  add('App', settings.sidebar ? 'Hide sidebar' : 'Show sidebar', () => $('#sidebar-btn').click());
  add('App', 'Back up everything…', () => backUp());
  add('App', 'Restore from backup…', () => pickBackup());
  add('App', 'Keyboard shortcuts', () => shortcutsEl.showModal(), '?');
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
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    void loadScripts();
    if (!palette.current?.isOpen) {
      void palette.use((p) => p.open());
    }
    return;
  }
  if (pane.replay.active && e.shiftKey && e.key === 'ArrowRight') {
    e.preventDefault();
    pane.replay.stepOnce();
    return;
  }
  if (e.altKey && e.code === 'KeyR') {
    e.preventDefault();
    pane.chart.resetView();
    return;
  }
  if (e.altKey && e.code === 'KeyS') {
    e.preventDefault();
    snapshot('download');
    return;
  }
  if (e.altKey && e.code === 'KeyA' && !alertDialog.current?.isOpen) {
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
    alertDialog.current?.isOpen ||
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
applySidebar();
applyFont();
buildPanes();
if (linkedSymbol && !linkedSymbol.includes(':')) {
  void openLinkedTicker(linkedSymbol);
}
applyMagnet();
setDrawingsVisible(!settings.drawingsHidden);
const alertsStarted = alertSync.start();
void listAlerts.start();
const paperStarted = paperClient.start();
// Registered up front, not only for push, so the browser offers to install tickr as an app.
void navigator.serviceWorker?.register('/sw.js').catch(() => {});
if (panes.some((p) => usesScripts(p.settings.indicators))) {
  void loadScripts();
}
void Promise.all([alertsStarted, paperStarted]).then(finishRestore);
// Symbol search and drawing code are what most visits need next, so they load as soon as the browser is idle.
const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1500));
idle(() => {
  void symbolSearch.use(() => {});
  void import('./chart/drawingRender').catch(() => {});
});
