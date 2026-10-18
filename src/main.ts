import './styles.css';
import { Chart, type ChartType } from './chart/Chart';
import type { Tool } from './chart/drawings';
import { formatPrice, pricePrecision } from './chart/format';
import { darkTheme, lightTheme } from './chart/theme';
import { BinanceFeed } from './data/binance';
import { INTERVAL_MS, INTERVALS, type Candle, type ConnectionState, type DataFeed } from './data/types';
import { INDICATORS } from './indicators/registry';
import { loadDrawings, loadSettings, saveDrawings, saveSettings } from './store';
import { SymbolSearch } from './ui/symbolSearch';
import { Watchlist } from './ui/watchlist';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
};

const PAGE_SIZE = 1000;
const feed: DataFeed = new BinanceFeed();
const settings = loadSettings();
const persist = () => saveSettings(settings);

let symbolList: Promise<string[]> | null = null;
const getSymbols = () => (symbolList ??= feed.listSymbols().catch((e) => ((symbolList = null), Promise.reject(e))));

const chart = new Chart($('#chart'), {
  onNeedHistory: () => void loadHistory(),
  onDrawingsChange: (d) => saveDrawings(settings.symbol, d),
  onToolChange: (t) => renderTools(t),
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
  $('#symbol-label').textContent = symbol;
  chart.setTitle(`${symbol} · ${interval}`);
  chart.setData([], INTERVAL_MS[interval]);
  chart.setDrawings(loadDrawings(symbol));
  watchlist.setActive(symbol);

  try {
    const candles = await feed.fetchCandles(symbol, interval, { limit: PAGE_SIZE });
    if (token !== loadToken) return;
    if (candles.length === 0) throw new Error('No data returned for this symbol.');
    historyDone = candles.length < PAGE_SIZE;
    chart.setData(candles, INTERVAL_MS[interval]);
    updateDocumentTitle(candles[candles.length - 1]);
    unsubscribeLive = feed.subscribeCandles(symbol, interval, onLiveCandle, setStatus);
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
    void (missing > PAGE_SIZE - 10 ? load() : backfill());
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
  document.title = `${settings.symbol} ${formatPrice(c.close, pricePrecision(c.close))} · tickr`;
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
  settings.symbol = symbol.toUpperCase();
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

const indBtn = $('#ind-btn');
const indMenu = $('#ind-menu');
const groups = [...new Set(INDICATORS.map((d) => d.group))];
indMenu.innerHTML =
  groups
    .map(
      (g) =>
        `<h4>${g}</h4>` +
        INDICATORS.filter((d) => d.group === g)
          .map(
            (d) =>
              `<label><input type="checkbox" value="${d.id}" /><span>${d.name}</span>` +
              (d.usage ? `<small title="Public TradingView scripts using this concept, out of 977 (TA 101)">${d.usage}</small>` : '') +
              '</label>',
          )
          .join(''),
    )
    .join('') +
  '<hr /><label><input type="checkbox" value="__volume" /><span>Volume bars</span></label>' +
  '<p class="menu-note">Numbers: how many of 977 public TradingView scripts use the concept, from ' +
  '<a href="https://ta.cognicode.org" target="_blank" rel="noopener">TA 101</a>.</p>';
for (const input of indMenu.querySelectorAll<HTMLInputElement>('input')) {
  input.checked = input.value === '__volume' ? settings.volume : settings.indicators.includes(input.value);
  input.addEventListener('change', () => {
    if (input.value === '__volume') {
      settings.volume = input.checked;
      chart.setVolumeVisible(input.checked);
    } else {
      const on = new Set(settings.indicators);
      if (input.checked) on.add(input.value);
      else on.delete(input.value);
      settings.indicators = INDICATORS.filter((d) => on.has(d.id)).map((d) => d.id);
      chart.setIndicators(settings.indicators);
    }
    persist();
  });
}
const setMenuOpen = (open: boolean) => {
  indMenu.hidden = !open;
  indBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    const r = indBtn.getBoundingClientRect();
    indMenu.style.top = `${r.bottom + 4}px`;
    indMenu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - indMenu.offsetWidth - 8))}px`;
  }
};
indBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  setMenuOpen(indMenu.hidden !== false);
});
document.addEventListener('click', (e) => {
  if (!indMenu.hidden && !indMenu.contains(e.target as Node)) setMenuOpen(false);
});

const toolsEl = $('#tools');
for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
  b.addEventListener('click', () => chart.setTool(b.dataset.tool as Tool));
}
function renderTools(active: Tool) {
  for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    b.classList.toggle('active', b.dataset.tool === active);
  }
}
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

const search = new SymbolSearch($<HTMLDialogElement>('#search'), getSymbols);
$('#symbol-btn').addEventListener('click', () => search.open(selectSymbol));

const watchlist = new Watchlist($<HTMLUListElement>('#watch-list'), feed, {
  symbols: settings.watchlist,
  onSelect: selectSymbol,
  onChange: (symbols) => {
    settings.watchlist = symbols;
    persist();
  },
});
$('#watch-add').addEventListener('click', () => search.open((s) => watchlist.add(s)));

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (search.isOpen || e.ctrlKey || e.metaKey || e.altKey) return;
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return;
  if (/^[a-z0-9]$/i.test(e.key)) {
    e.preventDefault();
    search.open(selectSymbol, e.key.toUpperCase());
  }
});

applyTheme();
renderIntervals();
renderTools('cursor');
chart.setChartType(settings.chartType);
chart.setVolumeVisible(settings.volume);
chart.setIndicators(settings.indicators);
void load();
