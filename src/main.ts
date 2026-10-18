import './styles.css';
import { AlertEngine, CONDITIONS, type Alert, type AlertEvent } from './alerts';
import { Chart, type ChartContextInfo, type ChartType } from './chart/Chart';
import { newId, type Tool } from './chart/drawings';
import type { LegendAction } from './chart/legend';
import { formatPrice, pricePrecision } from './chart/format';
import { darkTheme, lightTheme } from './chart/theme';
import { BinanceFeed } from './data/binance';
import { CompositeFeed } from './data/composite';
import { newYorkDay, utcDay } from './data/sessions';
import { StocksFeed } from './data/stocks';
import { parseSymbol } from './data/symbols';
import { INTERVAL_MS, INTERVALS, type Candle, type ConnectionState, type DataFeed } from './data/types';
import { defaultParams, indicatorById, type ComputeContext, type IndicatorInstance } from './indicators/registry';
import {
  loadAlertLog,
  loadAlerts,
  loadDrawings,
  loadSettings,
  saveAlertLog,
  saveAlerts,
  saveDrawings,
  saveSettings,
  type LineTool,
} from './store';
import { AlertDialog } from './ui/alertDialog';
import { AlertsPanel } from './ui/alertsPanel';
import { chime, desktopNotify, ensureNotificationPermission, toast } from './ui/notify';
import { copyText, showContextMenu, type MenuItem } from './ui/contextMenu';
import { IndicatorDialog } from './ui/indicatorDialog';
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
  } catch (err) {
    if (token !== loadToken) return;
    setStatus('closed');
    showError(`Couldn't load ${symbol}`, err instanceof Error ? err.message : String(err));
  }
}

function onLiveCandle(c: Candle) {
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
    historyBusy = false;
  } catch {
    setTimeout(() => {
      if (token === loadToken) historyBusy = false;
    }, 5000);
  }
}

function updateDocumentTitle(c: Candle) {
  document.title = `${parseSymbol(settings.symbol).ticker} ${formatPrice(c.close, pricePrecision(c.close))} · tickr`;
}

function setStatus(s: ConnectionState) {
  const el = $('#status');
  el.className = `status ${s}`;
  el.querySelector('span')!.textContent = s === 'open' ? 'Live' : s === 'connecting' ? 'Connecting' : 'Offline';
}

function showError(title: string | null, detail = '') {
  const el = $('#error');
  el.hidden = !title;
  if (!title) return;
  el.innerHTML = '<strong></strong><span></span>';
  el.querySelector('strong')!.textContent = title;
  el.querySelector('span')!.textContent = detail;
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

function onIndicatorAction(uid: string, action: LegendAction, x: number, y: number) {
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
  hline: { label: 'Horizontal line', key: 'Alt+H', icon: '<path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" />' },
  vline: { label: 'Vertical line', key: 'Alt+V', icon: '<path d="M8 1v14" /><circle cx="8" cy="8" r="1.5" />' },
};
const SHORTCUTS: Record<string, Tool> = { KeyT: 'trend', KeyH: 'hline', KeyV: 'vline', KeyF: 'fib', KeyB: 'rect', KeyM: 'measure' };

const toolsEl = $('#tools');
const lineToolEl = $('#line-tool');
for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
  b.addEventListener('click', () => chart.setTool(b.dataset.tool as Tool));
}
function selectTool(tool: Tool) {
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
});
$('#symbol-btn').addEventListener('click', () => search.open(selectSymbol));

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

let alerts: Alert[] = loadAlerts();
let alertLog: AlertEvent[] = loadAlertLog();
let alertFeedKey = '';
let unsubscribeAlertFeed = () => {};
const alertDialog = new AlertDialog($<HTMLDialogElement>('#alert-dialog'));
const alertEngine = new AlertEngine(fireAlert);
const alertsPanel = new AlertsPanel($('.side-pane[data-pane=alerts]'), {
  onOpen: selectSymbol,
  onToggle: (id) => toggleAlert(id),
  onEdit: (id) => void editAlert(id),
  onDelete: (id) => deleteAlert(id),
  onNew: () => void createAlert(),
  onClearLog: () => {
    alertLog = [];
    saveAlertLog(alertLog);
    renderAlerts();
  },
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
  alerts = next;
  saveAlerts(alerts);
  renderAlerts();
  syncAlertLines();
  const symbols = [...new Set(alerts.filter((a) => a.active).map((a) => a.symbol))].sort();
  if (symbols.join() === alertFeedKey) return;
  alertFeedKey = symbols.join();
  unsubscribeAlertFeed();
  for (const s of symbols) alertEngine.forget(s);
  unsubscribeAlertFeed = feed.subscribeTickers(symbols, (t) => alertEngine.check(alerts, t.symbol, t.price));
}

function updateAlert(id: string, change: (a: Alert) => Alert) {
  setAlerts(alerts.map((a) => (a.id === id ? change(a) : a)));
}

const toggleAlert = (id: string) => updateAlert(id, (a) => ({ ...a, active: !a.active, fired: a.active ? a.fired : undefined }));
const deleteAlert = (id: string) => setAlerts(alerts.filter((a) => a.id !== id));

async function createAlert(price = chart.lastCandle()?.close) {
  if (price === undefined) return;
  void ensureNotificationPermission();
  const alert = await alertDialog.open(settings.symbol, price);
  if (alert) setAlerts([...alerts, alert]);
}

async function editAlert(id: string) {
  const existing = alerts.find((a) => a.id === id);
  if (!existing) return;
  const alert = await alertDialog.open(existing.symbol, existing.price, existing);
  if (alert) updateAlert(id, () => alert);
}

function fireAlert(alert: Alert, price: number, now: number) {
  const ticker = parseSymbol(alert.symbol).ticker;
  const text = `${ticker} ${CONDITIONS[alert.condition].toLowerCase()} ${formatPrice(alert.price, pricePrecision(alert.price))}`;
  alertLog = [{ alertId: alert.id, symbol: alert.symbol, text, price, time: now }, ...alertLog].slice(0, 100);
  saveAlertLog(alertLog);
  updateAlert(alert.id, (a) => ({ ...a, fired: now, active: a.repeat }));
  const body = alert.message ?? `Price ${formatPrice(price, pricePrecision(price))}`;
  const open = () => selectSymbol(alert.symbol);
  toast(text, body, open);
  desktopNotify(text, body, open);
  chime();
}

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
  if (drawingId) {
    items.push({ label: 'Delete drawing', hint: 'Del', danger: true, action: () => chart.deleteDrawing(drawingId) }, 'separator');
  }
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
setAlerts(alerts);
renderIntervals();
renderTools('cursor');
chart.setChartType(settings.chartType);
chart.setScaleMode(settings.scaleMode);
chart.setVolumeVisible(settings.volume);
chart.setIndicators(settings.indicators);
void load();
