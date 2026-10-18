import './styles.css';
import type { Alert, AlertEvent } from './alerts';
import { AlertSync } from './alertSync';
import { Chart, type ChartContextInfo, type ChartType } from './chart/Chart';
import {
  DRAWING_COLORS,
  newId,
  styleable,
  type DashStyle,
  type Drawing,
  type DrawingStyle,
  type Tool,
} from './chart/drawings';
import type { LegendAction } from './chart/legend';
import { formatCrosshairTime, formatPrice, pricePrecision } from './chart/format';
import { darkTheme, lightTheme } from './chart/theme';
import { BinanceFeed } from './data/binance';
import { CompositeFeed } from './data/composite';
import { newYorkDay, utcDay } from './data/sessions';
import { StocksFeed } from './data/stocks';
import { parseSymbol, qualify } from './data/symbols';
import { INTERVAL_MS, INTERVALS, type Candle, type ConnectionState, type DataFeed } from './data/types';
import { defaultParams, indicatorById, type ComputeContext, type IndicatorInstance } from './indicators/registry';
import { loadDrawings, loadSettings, saveDrawings, saveSettings, type LineTool } from './store';
import { AlertDialog } from './ui/alertDialog';
import { AlertsPanel } from './ui/alertsPanel';
import { chime, desktopNotify, ensureNotificationPermission, toast } from './ui/notify';
import { copyText, showContextMenu, type MenuItem } from './ui/contextMenu';
import { ConnectStocksDialog } from './ui/connectStocks';
import { IndicatorDialog } from './ui/indicatorDialog';
import { Replay } from './ui/replay';
import { IndicatorSettings } from './ui/indicatorSettings';
import { promptDialog } from './ui/prompt';
import { SymbolSearch } from './ui/symbolSearch';
import { Watchlist } from './ui/watchlist';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
};

const PAGE_SIZE = 1000;
const stocks = new StocksFeed();
const feed: DataFeed = new CompositeFeed({ crypto: new BinanceFeed(), us: stocks });
const settings = loadSettings();
const persist = () => saveSettings(settings);
const linkedSymbol = new URLSearchParams(location.search).get('symbol');
if (linkedSymbol) {
  settings.symbol = qualify(linkedSymbol.toUpperCase());
  persist();
  history.replaceState(null, '', location.pathname);
}

const chart = new Chart($('#chart'), {
  onNeedHistory: () => void loadHistory(),
  onDrawingsChange: (d) => saveDrawings(settings.symbol, d),
  onToolChange: (t) => renderTools(t),
  onContextMenu: (info) => showChartMenu(info),
  onIndicatorAction: (uid, action, x, y) => onIndicatorAction(uid, action, x, y),
  onScaleModeChange: (mode) => {
    settings.scaleMode = mode;
    persist();
  },
  onAlertMove: (id, price) => updateAlert(id, (a) => ({ ...a, price, active: true, fired: undefined })),
  onHistoryChange: (canUndo, canRedo) => {
    $<HTMLButtonElement>('#undo').disabled = !canUndo;
    $<HTMLButtonElement>('#redo').disabled = !canRedo;
  },
});

const context = (): ComputeContext => ({
  intervalMs: INTERVAL_MS[settings.interval],
  sessionOf: parseSymbol(settings.symbol).market === 'us' ? newYorkDay : utcDay,
});

let loadToken = 0;
let unsubscribeLive = () => {};
let historyBusy = false;
let historyDone = false;
let backfilling = false;

async function load() {
  const token = ++loadToken;
  const { symbol, interval } = settings;
  if (replay.active) {
    replay.reset();
    replayButton.classList.remove('active');
  }
  unsubscribeLive();
  historyBusy = false;
  historyDone = false;
  backfilling = false;
  showError(null);
  setStatus('connecting');
  const { ticker, exchange, market } = parseSymbol(symbol);
  $('#symbol-label').textContent = ticker;
  chart.setTitle(market === 'us' ? `${ticker} · ${exchange} · ${interval}` : `${ticker} · ${interval}`);
  chart.setData([], context());
  chart.setDrawings(loadDrawings(symbol));
  syncAlertLines();
  watchlist.setActive(symbol);

  try {
    const candles = await feed.fetchCandles(symbol, interval, { limit: PAGE_SIZE });
    if (token !== loadToken) return;
    if (candles.length === 0) throw new Error('No data returned for this symbol.');
    historyDone = candles.length < PAGE_SIZE;
    chart.setData(candles, context());
    updateDocumentTitle(candles[candles.length - 1]);
    unsubscribeLive = feed.subscribeCandles(symbol, interval, onLiveCandle, setStatus, candles[candles.length - 1]);
    void loadComparisons();
  } catch (err) {
    if (token !== loadToken) return;
    setStatus('closed');
    const problem = market === 'us' ? await stocks.problem() : null;
    if (token !== loadToken) return;
    if (problem?.connect) {
      showError(`${ticker} needs US stock data`, problem.message, { label: 'Connect US stocks…', run: () => connectStocks.open() });
    } else {
      showError(`Couldn't load ${symbol}`, err instanceof Error ? err.message : String(err));
    }
  }
}

function onLiveCandle(c: Candle) {
  if (replay.active) return;
  if (backfilling) return;
  const last = chart.lastCandle();
  const missing = last ? (c.time - last.time) / INTERVAL_MS[settings.interval] : 0;
  if (settings.interval !== '1M' && missing > 1.5) {
    const crypto = parseSymbol(settings.symbol).market === 'crypto';
    void (crypto && missing > PAGE_SIZE - 10 ? load() : backfill());
    return;
  }
  chart.update(c);
  updateDocumentTitle(c);
}

async function backfill() {
  const token = loadToken;
  backfilling = true;
  try {
    const recent = await feed.fetchCandles(settings.symbol, settings.interval, { limit: PAGE_SIZE });
    if (token !== loadToken) return;
    for (const c of recent) chart.update(c);
  } catch {
    // The next live tick still sees the gap and retries.
  } finally {
    if (token === loadToken) backfilling = false;
  }
}

async function loadHistory() {
  if (replay.active) return;
  const first = chart.firstCandle();
  if (historyBusy || historyDone || !first) return;
  const token = loadToken;
  historyBusy = true;
  try {
    const older = await feed.fetchCandles(settings.symbol, settings.interval, {
      endTime: first.time - 1,
      limit: PAGE_SIZE,
    });
    if (token !== loadToken) return;
    if (older.length < PAGE_SIZE) historyDone = true;
    chart.prependData(older);
    void loadComparisonHistory(older[0]?.time, token);
    historyBusy = false;
  } catch {
    setTimeout(() => {
      if (token === loadToken) historyBusy = false;
    }, 5000);
  }
}

async function loadComparisonHistory(target: number | undefined, token: number) {
  if (target === undefined) return;
  await Promise.all(
    settings.comparisons.map(async ({ id }) => {
      const start = chart.comparisonStart(id);
      if (start === undefined || start <= target) return;
      const older = await feed.fetchCandles(id, settings.interval, { endTime: start - 1, limit: PAGE_SIZE }).catch(() => []);
      if (token === loadToken) chart.prependComparison(id, older);
    }),
  );
}

function updateDocumentTitle(c: Candle) {
  document.title = `${parseSymbol(settings.symbol).ticker} ${formatPrice(c.close, pricePrecision(c.close))} · tickr`;
}

function setStatus(s: ConnectionState) {
  const el = $('#status');
  el.className = `status ${s}`;
  el.querySelector('span')!.textContent = s === 'open' ? 'Live' : s === 'connecting' ? 'Connecting' : 'Offline';
}

function showError(title: string | null, detail = '', action?: { label: string; run: () => void }) {
  const el = $('#error');
  el.hidden = !title;
  if (!title) return;
  el.innerHTML = '<strong></strong><span></span>';
  el.querySelector('strong')!.textContent = title;
  el.querySelector('span')!.textContent = detail;
  if (!action) return;
  const button = document.createElement('button');
  button.className = 'btn primary';
  button.textContent = action.label;
  button.addEventListener('click', action.run);
  el.append(button);
}

function selectSymbol(symbol: string) {
  settings.symbol = symbol;
  persist();
  void load();
}

const intervalsEl = $('#intervals');
for (const iv of INTERVALS) {
  const b = document.createElement('button');
  b.textContent = iv === '1d' ? '1D' : iv === '1w' ? '1W' : iv;
  b.dataset.interval = iv;
  b.addEventListener('click', () => {
    settings.interval = iv;
    persist();
    renderIntervals();
    void load();
  });
  intervalsEl.appendChild(b);
}
function renderIntervals() {
  for (const b of intervalsEl.querySelectorAll<HTMLButtonElement>('button')) {
    b.classList.toggle('active', b.dataset.interval === settings.interval);
  }
}

const chartTypeEl = $<HTMLSelectElement>('#chart-type');
chartTypeEl.value = settings.chartType;
chartTypeEl.addEventListener('change', () => {
  settings.chartType = chartTypeEl.value as ChartType;
  persist();
  chart.setChartType(settings.chartType);
});

function setIndicators(list: IndicatorInstance[]) {
  settings.indicators = list;
  persist();
  chart.setIndicators(list);
}

const indicators = new IndicatorDialog($<HTMLDialogElement>('#indicators'), {
  get: () => settings.indicators,
  set: setIndicators,
  volume: {
    get: () => settings.volume,
    set: (on) => {
      settings.volume = on;
      persist();
      chart.setVolumeVisible(on);
    },
  },
});
$('#ind-btn').addEventListener('click', () => indicators.open());
$('#compare-btn').addEventListener('click', () => search.open(addComparison));

const replayButton = $('#replay-btn');
const replay = new Replay($('#replay-bar'), {
  snapshot: () => chart.candlesSnapshot(),
  restart: (candles) => chart.setData(candles, context()),
  push: (candle) => chart.update(candle),
  pick: (onPick) => chart.pickBar(onPick),
  exit: () => {
    replayButton.classList.remove('active');
    void load();
  },
  describe: (time) => formatCrosshairTime(time, INTERVAL_MS[settings.interval]),
});
replayButton.addEventListener('click', () => {
  if (replay.active) return replay.stop();
  replayButton.classList.add('active');
  replay.start();
});

const indicatorSettings = new IndicatorSettings($<HTMLDialogElement>('#ind-settings'), (inst) =>
  setIndicators(settings.indicators.map((i) => (i.uid === inst.uid ? inst : i))),
);

const isOverlay = (inst: IndicatorInstance) => !!indicatorById(inst.id)?.overlay;

function updateIndicator(uid: string, change: (inst: IndicatorInstance) => IndicatorInstance) {
  setIndicators(settings.indicators.map((i) => (i.uid === uid ? change(i) : i)));
}

function moveIndicator(uid: string, dir: -1 | 1) {
  const list = [...settings.indicators];
  const at = list.findIndex((i) => i.uid === uid);
  let to = at + dir;
  while (to >= 0 && to < list.length && isOverlay(list[to]) !== isOverlay(list[at])) to += dir;
  if (at < 0 || to < 0 || to >= list.length) return;
  [list[at], list[to]] = [list[to], list[at]];
  setIndicators(list);
}

function indicatorMenu(uid: string): MenuItem[] {
  const list = settings.indicators;
  const inst = list.find((i) => i.uid === uid);
  const def = inst && indicatorById(inst.id);
  if (!inst || !def) return [];
  const peers = list.filter((i) => isOverlay(i) === def.overlay);
  const first = peers[0]?.uid === uid;
  const last = peers[peers.length - 1]?.uid === uid;
  return [
    { label: 'Settings…', action: () => indicatorSettings.open(inst) },
    { label: inst.hidden ? 'Show' : 'Hide', action: () => updateIndicator(uid, (i) => ({ ...i, hidden: !i.hidden })) },
    { label: 'Duplicate', action: () => setIndicators([...list, { ...structuredClone(inst), uid: newId() }]) },
    def.overlay
      ? { label: 'Bring to front', disabled: last, action: () => moveIndicator(uid, 1) }
      : { label: 'Move pane up', disabled: first, action: () => moveIndicator(uid, -1) },
    def.overlay
      ? { label: 'Send to back', disabled: first, action: () => moveIndicator(uid, -1) }
      : { label: 'Move pane down', disabled: last, action: () => moveIndicator(uid, 1) },
    {
      label: 'Reset to defaults',
      action: () => updateIndicator(uid, (i) => ({ ...i, params: defaultParams(def), styles: undefined, hidden: false })),
    },
    'separator',
    { label: `Remove ${indicatorName(uid)}`, danger: true, action: () => setIndicators(list.filter((i) => i.uid !== uid)) },
  ];
}

const COMPARE_COLORS = ['#f0883e', '#a78bfa', '#2fa4a9', '#e05fa0', '#f0b429', '#5b8def', '#33c48d'];
let unsubscribeComparisons: (() => void)[] = [];

async function loadComparisons() {
  const token = loadToken;
  unsubscribeComparisons.forEach((u) => u());
  unsubscribeComparisons = [];
  const loaded = await Promise.all(
    settings.comparisons.map(async ({ id, hidden }, k) => {
      try {
        const candles = await feed.fetchCandles(id, settings.interval, { limit: PAGE_SIZE });
        return { id, label: parseSymbol(id).ticker, color: COMPARE_COLORS[k % COMPARE_COLORS.length], hidden: !!hidden, candles };
      } catch (e) {
        toast(`Couldn't compare ${parseSymbol(id).ticker}`, e instanceof Error ? e.message : String(e));
        return null;
      }
    }),
  );
  if (token !== loadToken) return;
  const ok = loaded.filter((c) => c !== null);
  chart.setComparisons(ok);
  unsubscribeComparisons = ok.map((c) =>
    feed.subscribeCandles(c.id, settings.interval, (candle) => chart.updateComparison(c.id, candle), undefined, c.candles[c.candles.length - 1]),
  );
}

function addComparison(id: string) {
  if (id === settings.symbol || settings.comparisons.some((c) => c.id === id)) return;
  settings.comparisons = [...settings.comparisons, { id }];
  persist();
  chart.setScaleMode('percent');
  void loadComparisons();
}

function removeComparison(id: string) {
  settings.comparisons = settings.comparisons.filter((c) => c.id !== id);
  persist();
  void loadComparisons();
}

function toggleComparison(id: string) {
  settings.comparisons = settings.comparisons.map((c) => (c.id === id ? { ...c, hidden: !c.hidden } : c));
  persist();
  chart.setComparisonHidden(id, !!settings.comparisons.find((c) => c.id === id)?.hidden);
}

function onIndicatorAction(uid: string, action: LegendAction, x: number, y: number) {
  if (uid.startsWith('cmp:')) {
    const id = uid.slice(4);
    if (action === 'remove') removeComparison(id);
    else if (action === 'toggle') toggleComparison(id);
    else showContextMenu(x, y, [{ label: 'Remove comparison', danger: true, action: () => removeComparison(id) }]);
    return;
  }
  const inst = settings.indicators.find((i) => i.uid === uid);
  if (!inst) return;
  if (action === 'toggle') updateIndicator(uid, (i) => ({ ...i, hidden: !i.hidden }));
  else if (action === 'settings') indicatorSettings.open(inst);
  else if (action === 'remove') setIndicators(settings.indicators.filter((i) => i.uid !== uid));
  else showContextMenu(x, y, indicatorMenu(uid));
}

const LINE_TOOLS: Record<LineTool, { label: string; key: string; icon: string }> = {
  trend: { label: 'Trend line', key: 'Alt+T', icon: '<path d="M2.5 13.5 13.5 2.5" /><circle cx="2.5" cy="13.5" r="1.5" /><circle cx="13.5" cy="2.5" r="1.5" />' },
  ray: { label: 'Ray', key: '', icon: '<path d="M3 13 14 2" /><circle cx="3" cy="13" r="1.5" /><path d="M10.5 2H14v3.5" />' },
  extended: { label: 'Extended line', key: '', icon: '<path d="M1 15 15 1" /><circle cx="5.5" cy="10.5" r="1.4" /><circle cx="10.5" cy="5.5" r="1.4" />' },
  arrow: { label: 'Arrow', key: 'Alt+W', icon: '<path d="M2.5 13.5 13 3" /><path d="M7.5 3H13v5.5" />' },
  channel: { label: 'Parallel channel', key: 'Alt+P', icon: '<path d="M1.5 11 11 3.5M5 14.5l9.5-7.5" /><circle cx="1.5" cy="11" r="1.2" /><circle cx="11" cy="3.5" r="1.2" />' },
  hline: { label: 'Horizontal line', key: 'Alt+H', icon: '<path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" />' },
  vline: { label: 'Vertical line', key: 'Alt+V', icon: '<path d="M8 1v14" /><circle cx="8" cy="8" r="1.5" />' },
};
const SHORTCUTS: Record<string, Tool> = {
  KeyT: 'trend',
  KeyH: 'hline',
  KeyV: 'vline',
  KeyF: 'fib',
  KeyB: 'rect',
  KeyM: 'measure',
  KeyN: 'text',
  KeyW: 'arrow',
  KeyP: 'channel',
};

const toolsEl = $('#tools');
const lineToolEl = $('#line-tool');
for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
  b.addEventListener('click', () => chart.setTool(b.dataset.tool as Tool));
}
function selectTool(tool: Tool) {
  if (tool !== 'cursor' && !chart.drawingsVisible) setDrawingsVisible(true);
  if (tool in LINE_TOOLS) {
    settings.lineTool = tool as LineTool;
    persist();
  }
  chart.setTool(tool);
}
function renderTools(active: Tool) {
  const line = LINE_TOOLS[settings.lineTool];
  lineToolEl.dataset.tool = settings.lineTool;
  lineToolEl.title = line.key ? `${line.label} (${line.key})` : line.label;
  lineToolEl.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${line.icon}</svg>`;
  for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    b.classList.toggle('active', b.dataset.tool === active);
  }
}
$('#line-pick').addEventListener('click', (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showContextMenu(
    r.left - 30,
    r.bottom + 4,
    (Object.keys(LINE_TOOLS) as LineTool[]).map((tool) => ({
      label: LINE_TOOLS[tool].label,
      hint: LINE_TOOLS[tool].key,
      action: () => selectTool(tool),
    })),
  );
});
const magnetEl = $('#magnet');
function applyMagnet() {
  chart.setMagnet(settings.magnet);
  magnetEl.classList.toggle('active', settings.magnet);
}
magnetEl.addEventListener('click', () => {
  settings.magnet = !settings.magnet;
  persist();
  applyMagnet();
});
$('#clear-drawings').addEventListener('click', () => chart.clearDrawings());
$('#undo').addEventListener('click', () => chart.undo());
$('#redo').addEventListener('click', () => chart.redo());

function setDrawingsVisible(on: boolean) {
  settings.drawingsHidden = !on;
  persist();
  chart.setDrawingsVisible(on);
  const toggle = $('#drawings-toggle');
  toggle.classList.toggle('active', !on);
  toggle.title = on ? 'Hide all drawings' : 'Show all drawings';
}
$('#drawings-toggle').addEventListener('click', () => setDrawingsVisible(!chart.drawingsVisible));

function restyle(id: string, patch: DrawingStyle) {
  const current = chart.getDrawing(id);
  if (!current) return;
  chart.updateDrawing(id, (d) => ({ ...d, style: { ...d.style, ...patch } }));
  settings.drawingStyles = { ...settings.drawingStyles, [current.kind]: { ...settings.drawingStyles[current.kind], ...patch } };
  persist();
  chart.setDrawingDefaults(settings.drawingStyles);
}

function drawingMenu(d: Drawing): MenuItem[] {
  const items: MenuItem[] = [];
  if (d.kind === 'text' && !d.locked) items.push({ label: 'Edit text…', action: () => chart.editText(d.id) });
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
        pick: (color) => restyle(d.id, { color }),
      });
    }
    items.push({
      caption: d.kind === 'text' ? 'Size' : 'Width',
      choices: [1, 2, 3, 4].map((w) => ({ value: String(w), label: String(w) })),
      selected: style.width === undefined ? undefined : String(style.width),
      pick: (w) => restyle(d.id, { width: Number(w) }),
    });
    if (d.kind !== 'text') {
      items.push({
        caption: 'Line',
        choices: [
          { value: 'solid', label: '—', title: 'Solid' },
          { value: 'dashed', label: '- -', title: 'Dashed' },
          { value: 'dotted', label: '···', title: 'Dotted' },
        ],
        selected: style.dash ?? 'solid',
        pick: (dash) => restyle(d.id, { dash: dash as DashStyle }),
      });
    }
  }
  items.push('separator', { label: 'Delete drawing', hint: 'Del', danger: true, action: () => chart.deleteDrawing(d.id) });
  return items;
}

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
  chart.setTheme(settings.theme === 'dark' ? darkTheme : lightTheme);
}
$('#theme-btn').addEventListener('click', () => {
  settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
  persist();
  applyTheme();
});

const search = new SymbolSearch($<HTMLDialogElement>('#search'), {
  search: (q) => feed.searchSymbols(q),
  stocksProblem: () => stocks.problem(),
  onConnect: () => connectStocks.open(),
});
$('#symbol-btn').addEventListener('click', () => search.open(selectSymbol));

const connectStocks = new ConnectStocksDialog(
  $<HTMLDialogElement>('#connect-stocks'),
  (keyId, secret) => stocks.connect(keyId, secret),
  () => {
    toast('US stocks connected', 'Reloading with live stock data…');
    setTimeout(() => location.reload(), 800);
  },
);

const promptEl = $<HTMLDialogElement>('#prompt');
promptEl.querySelector('[data-cancel]')!.addEventListener('click', () => promptEl.close());

const watchlist = new Watchlist($('#watchlist'), feed, {
  lists: settings.watchlists,
  activeId: settings.activeWatchlist,
  onSelect: selectSymbol,
  onChange: (lists, activeId) => {
    settings.watchlists = lists;
    settings.activeWatchlist = activeId;
    persist();
  },
  pickSymbol: (onPick) => search.open(onPick),
  prompt: (title, initial) => promptDialog(promptEl, title, initial),
});

const alertSync = new AlertSync(feed, {
  onChange: (list, log) => {
    alerts = list;
    alertLog = log;
    renderAlerts();
    syncAlertLines();
  },
  onFire: (event) => notifyFired(event),
  onError: (message) => toast('Alerts', message),
});
let alerts: Alert[] = alertSync.alerts;
let alertLog: AlertEvent[] = alertSync.log;
const alertDialog = new AlertDialog($<HTMLDialogElement>('#alert-dialog'));
const alertsPanel = new AlertsPanel($('.side-pane[data-pane=alerts]'), {
  onOpen: selectSymbol,
  onToggle: (id) => toggleAlert(id),
  onEdit: (id) => void editAlert(id),
  onDelete: (id) => deleteAlert(id),
  onNew: () => void createAlert(),
  onClearLog: () => alertSync.clearLog(),
});

function syncAlertLines() {
  chart.setAlertLines(alerts.filter((a) => a.symbol === settings.symbol).map(({ id, price, active }) => ({ id, price, active })));
}

function renderAlerts() {
  alertsPanel.render(alerts, alertLog);
  const active = alerts.filter((a) => a.active).length;
  $('.al-count').textContent = active ? String(active) : '';
}

function setAlerts(next: Alert[]) {
  alertSync.set(next);
}

function updateAlert(id: string, change: (a: Alert) => Alert) {
  setAlerts(alerts.map((a) => (a.id === id ? change(a) : a)));
}

const toggleAlert = (id: string) => updateAlert(id, (a) => ({ ...a, active: !a.active, fired: a.active ? a.fired : undefined }));
const deleteAlert = (id: string) => setAlerts(alerts.filter((a) => a.id !== id));

async function createAlert(price = chart.lastCandle()?.close) {
  if (price === undefined) return;
  void ensureNotificationPermission().then(() => alertSync.enablePush());
  const alert = await alertDialog.open(settings.symbol, price);
  if (alert) setAlerts([...alerts, alert]);
}

async function editAlert(id: string) {
  const existing = alerts.find((a) => a.id === id);
  if (!existing) return;
  const alert = await alertDialog.open(existing.symbol, existing.price, existing);
  if (alert) updateAlert(id, () => alert);
}

function notifyFired(event: AlertEvent) {
  const body = event.message ?? `Price ${formatPrice(event.price, pricePrecision(event.price))}`;
  const open = () => selectSymbol(event.symbol);
  toast(event.text, body, open);
  if (!alertSync.pushActive) desktopNotify(event.text, body, open);
  chime();
}

navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; symbol?: string }>) => {
  if (e.data?.type === 'open-symbol' && e.data.symbol) selectSymbol(e.data.symbol);
});

for (const tab of document.querySelectorAll<HTMLElement>('.side-tabs [data-pane]')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll<HTMLElement>('.side-tabs [data-pane]')) t.classList.toggle('active', t === tab);
    for (const pane of document.querySelectorAll<HTMLElement>('.side-pane')) pane.hidden = pane.dataset.pane !== tab.dataset.pane;
  });
}

function applySidebar() {
  document.body.classList.toggle('no-sidebar', !settings.sidebar);
  $('#sidebar-btn').classList.toggle('active', settings.sidebar);
}
$('#sidebar-btn').addEventListener('click', () => {
  settings.sidebar = !settings.sidebar;
  persist();
  applySidebar();
});

function indicatorName(uid: string) {
  const inst = settings.indicators.find((i) => i.uid === uid);
  const def = inst && indicatorById(inst.id);
  return inst && def ? def.label({ ...defaultParams(def), ...inst.params }) : 'indicator';
}

function showChartMenu(info: ChartContextInfo) {
  const { ticker } = parseSymbol(settings.symbol);
  const items: MenuItem[] = [];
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
  if (drawing) items.push(...drawingMenu(drawing), 'separator');
  if (indicatorUid) {
    const isPane = !info.mainPane;
    items.push(...indicatorMenu(indicatorUid));
    if (isPane) items.push({ label: 'Auto-scale pane', action: () => chart.autoScale(indicatorUid) });
    items.push('separator');
  }
  if (info.region === 'priceAxis' && info.mainPane) {
    const mode = chart.scaleMode;
    const toggle = (m: 'log' | 'percent') => chart.setScaleMode(mode === m ? 'linear' : m);
    items.push(
      { label: 'Auto-scale price', action: () => chart.autoScale() },
      { label: `${mode === 'log' ? '✓ ' : ''}Logarithmic scale`, action: () => toggle('log') },
      { label: `${mode === 'percent' ? '✓ ' : ''}Percent scale`, action: () => toggle('percent') },
      'separator',
    );
  }
  items.push({ label: 'Reset chart view', hint: 'Alt+R', action: () => chart.resetView() });
  if (price !== undefined) {
    const text = formatPrice(price, info.precision);
    items.push({ label: `Copy price ${text}`, action: () => copyText(text.replace(/,/g, '')) });
    if (info.mainPane) {
      items.push(
        { label: `Add alert at ${text}`, hint: 'Alt+A', action: () => void createAlert(price) },
        { label: `Add horizontal line at ${text}`, action: () => chart.addHorizontalLine(price) },
      );
    }
  }
  const listed = watchlist.has(settings.symbol);
  items.push(
    {
      label: listed ? `${ticker} is in ${watchlist.activeName}` : `Add ${ticker} to ${watchlist.activeName}`,
      disabled: listed,
      action: () => watchlist.add(settings.symbol),
    },
    'separator',
    { label: 'Indicators…', hint: '/', action: () => indicators.open() },
    { label: 'Remove all drawings', danger: true, disabled: !chart.hasDrawings(), action: () => chart.clearDrawings() },
    { label: 'Remove all indicators', danger: true, disabled: !settings.indicators.length, action: () => setIndicators([]) },
  );
  showContextMenu(info.clientX, info.clientY, items);
}

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (replay.active && e.shiftKey && e.key === 'ArrowRight') {
    e.preventDefault();
    replay.stepOnce();
    return;
  }
  if (e.altKey && e.code === 'KeyR') {
    e.preventDefault();
    chart.resetView();
    return;
  }
  if (e.altKey && e.code === 'KeyA' && !alertDialog.isOpen) {
    e.preventDefault();
    void createAlert();
    return;
  }
  if (e.altKey && SHORTCUTS[e.code] && !search.isOpen && !indicators.isOpen && !indicatorSettings.isOpen) {
    e.preventDefault();
    selectTool(SHORTCUTS[e.code]);
    return;
  }
  if (search.isOpen || indicators.isOpen || indicatorSettings.isOpen || alertDialog.isOpen || promptEl.open) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return;
  if (e.key === '/') {
    e.preventDefault();
    indicators.open();
  } else if (/^[a-z0-9]$/i.test(e.key)) {
    e.preventDefault();
    search.open(selectSymbol, e.key.toUpperCase());
  }
});

applyTheme();
applySidebar();
applyMagnet();
void alertSync.start();
chart.setDrawingDefaults(settings.drawingStyles);
setDrawingsVisible(!settings.drawingsHidden);
renderIntervals();
renderTools('cursor');
chart.setChartType(settings.chartType);
chart.setScaleMode(settings.scaleMode);
chart.setVolumeVisible(settings.volume);
chart.setIndicators(settings.indicators);
void load();
