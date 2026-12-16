import { formatPrice, pricePrecision } from '../chart/format';
import type { SymbolInfo } from '../data/symbols';
import { tickerOf } from '../data/symbols';
import type { Candle, Ticker } from '../data/types';
import {
  heldBefore,
  history,
  changeSince,
  rangeBase,
  rangeOpen,
  holdingsOf,
  inKnownPortfolios,
  ledgerProblems,
  newTradeId,
  feesOf,
  lotsOf,
  putTrade,
  realisedOf,
  salesOf,
  removeTrade,
  valuate,
  type HistoryPoint,
  type Holding,
  type Quote,
  type HoldingValue,
  type Portfolio,
  type Trade,
} from '../portfolio';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { DatePicker, isoDate } from './datePicker';
import { setHtml, setText } from './dom';
import { showContextMenu, type MenuItem } from './contextMenu';
import { escapeHtml } from './html';
import { foreignQuote } from '../data/quote';
import { download, toCsv } from '../export';
import { statementOf, statementPeriods } from '../portfolioStatement';
import { undoToast } from './notify';
import { money, parseDecimal, qtyText, signedMoney, tone } from './money';
import { PortfolioChart, RANGES, rangeStart, type ChartMode, type Range } from './portfolioChart';

export interface PortfolioPanelOptions {
  trades(): Trade[];
  shares(trades: Trade[]): Trade[];
  save(trades: Trade[]): void;
  portfolios(): Portfolio[];
  savePortfolios(portfolios: Portfolio[]): void;
  prompt(title: string, initial?: string): Promise<string | null>;
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  search(query: string): Promise<SymbolInfo[]>;
  bars(symbol: string, interval: string, limit: number): Promise<Candle[]>;
  onSelect(symbol: string): void;
  onAlert(): void;
}

const price = (v: number) => formatPrice(v, pricePrecision(v));
const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;
const CONFIRM_MS = 4000;
const WEEK_MS = 7 * 86_400_000;
const GAIN_VIEWS = [
  { key: 'all', label: 'All', title: 'Gain since you bought' },
  { key: 'day', label: 'Day', title: 'Change over the latest session, or the last 24 hours for crypto' },
  { key: 'week', label: 'Week', title: 'Change over the last 7 days' },
  { key: 'qty', label: 'Qty', title: 'How many you hold, at what price' },
] as const;
type GainView = (typeof GAIN_VIEWS)[number]['key'];
const DAY = 86_400_000;
const CLOSES_MS = 30 * 60_000;
const INTRADAY: Partial<Record<Range, { interval: string; step: number; limit: number }>> = {
  '1D': { interval: '5m', step: 5 * 60_000, limit: 300 },
  '1W': { interval: '1h', step: 3_600_000, limit: 200 },
};
const INTRADAY_MS = 60_000;
const BENCHMARKS = [
  { symbol: 'NASDAQ:QQQ', name: 'Nasdaq 100' },
  { symbol: 'ARCA:SPY', name: 'S&P 500' },
];
const FIRST = '';
const FIRST_NAME = 'My portfolio';
const ALL = 'all';
const MAX_NAME = 128;
const SUGGESTIONS = 6;
const MAX_DAYS = 1000;

type SortKey = 'value' | 'gain' | 'gainPct' | 'symbol' | 'manual';
const SORTS: [key: SortKey, label: string][] = [
  ['value', 'Value'],
  ['gain', 'Gain'],
  ['gainPct', 'Gain %'],
  ['symbol', 'Symbol'],
  ['manual', 'Your order'],
];

function savedSort(): { key: SortKey; dir: 1 | -1 } {
  const saved = read<{ key: SortKey; dir: 1 | -1 }>(KEYS.holdingsSort);
  return saved && SORTS.some(([k]) => k === saved.key) && (saved.dir === 1 || saved.dir === -1) ? saved : { key: 'value', dir: -1 };
}
const EXPAND = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg>';
const SHRINK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" /></svg>';
const DOUBLE_TAP_MS = 350;
const SWAP = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13" /></svg>';
const DOWN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>';
const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>';
const BELL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3zM6.5 13.5a1.5 1.5 0 0 0 3 0" /></svg>';
type SectionName = 'holdings' | 'form' | 'trades' | 'statement';

const dateInput = (t: number) => isoDate(new Date(t));

const hash = (text: string) => {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return h;
};
const thisYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const otherYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const dayHeading = (t: number) => (new Date(t).getFullYear() === new Date().getFullYear() ? thisYear : otherYear).format(t);
const shortDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

const periodLabel = (period: string) =>
  period.length === 4
    ? period
    : new Date(+period.slice(0, 4), +period.slice(5) - 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

const section = (name: SectionName, title: string, body: string, extra = '') =>
  `<section class="pf-section" data-section="${name}">` +
  `<header class="pf-sec-head"><button type="button" class="wl-toggle" data-toggle="${name}" aria-expanded="true">` +
  `${CHEVRON}<span class="pf-sec-title">${title}</span><span class="pt-count"></span></button>${extra}</header>${body}</section>`;

export class PortfolioPanel {
  private readonly root: HTMLElement;
  private readonly opts: PortfolioPanelOptions;
  private readonly quotes = new Map<string, Quote>();
  private readonly closes = new Map<string, { at: number; days: number; bars: Candle[] }>();
  private gainView: GainView = GAIN_VIEWS.find((v) => v.key === read<string>(KEYS.gainView))?.key ?? 'all';
  private readonly intraday = new Map<string, { at: number; bars: Candle[] }>();
  // Redrawing the form asks again, so a failure must not turn that into a loop.
  private readonly closesFailed = new Map<string, number>();
  // The panel redraws on every live price; asking again each time floods the server with duplicate requests.
  private readonly requests = new Map<string, Promise<void>>();
  private readonly chart: PortfolioChart;
  private range: Range = RANGES.includes(read<Range>(KEYS.portfolioRange) as Range) ? (read<Range>(KEYS.portfolioRange) as Range) : '3M';
  private mode: ChartMode = read<ChartMode>(KEYS.portfolioChart) === 'gain' ? 'gain' : 'value';
  private benchmark = BENCHMARKS.find((b) => b.symbol === read<string>(KEYS.portfolioBenchmark));
  private target: string | null = null;
  private side: Trade['side'] = 'buy';
  private editing: Trade | null = null;
  private view = read<string>(KEYS.portfolioShown) ?? ALL;
  // The portfolio picked in the form.
  private place = FIRST;
  private confirming: { what: string; timer: number } | null = null;
  private suggestions: SymbolInfo[] = [];
  private searchTimer = 0;
  private historyKey = '';
  private readonly loadingCloses = new Set<string>();
  private lastTap: { symbol: string; timer: number } | null = null;
  private history: string | null = null;
  private collapsed: Partial<Record<SectionName, boolean>> = { trades: true, statement: true, ...read<object>(KEYS.portfolioCollapsed) };
  private statementPeriod = read<string>(KEYS.statement) ?? '';
  private sort = savedSort();
  private order: string[] = read<string[]>(KEYS.holdingsOrder) ?? [];
  private dragged: HTMLElement | null = null;
  private unwatch = () => {};
  private watchKey = '';
  private frame = 0;
  private visibleFrom: unknown[] = [];
  private visibleTrades: Trade[] = [];
  // What each list was last drawn from: live prices redraw the panel but change neither.
  private tradesFrom: unknown[] = [];
  private statementFrom: unknown[] = [];
  private readonly periodFrom = new DatePicker({
    label: 'First day',
    max: () => this.periodTo.value || dateInput(Date.now()),
    onChange: () => this.periodChanged(),
  });
  private readonly periodTo = new DatePicker({
    label: 'Last day',
    max: () => dateInput(Date.now()),
    onChange: () => this.periodChanged(),
  });
  private readonly date = new DatePicker({
    label: 'Day of the trade',
    max: () => dateInput(Date.now()),
    onChange: () => this.renderForm(),
  });

  constructor(root: HTMLElement, opts: PortfolioPanelOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="pf-bar"><button type="button" class="pf-pick" data-act="portfolios" aria-haspopup="menu" title="Portfolios"><strong></strong>${DOWN}</button></div>
      <div class="pt-account">
        <div data-figure="value"><small></small><strong></strong><small></small></div>
        <div data-figure="gain"><small></small><strong></strong><small></small></div>
        <div data-figure="realised"><small></small><strong></strong><small></small></div>
        <div data-figure="day"><small></small><strong></strong><small></small></div>
      </div>
      <button type="button" class="pf-short" hidden></button>
      <section class="pf-chart" hidden>
        <div class="pf-chart-bar">
          <div class="search-tabs pf-ranges" role="group" aria-label="Range">${RANGES.map((r) => `<button type="button" data-range="${r}">${r}</button>`).join('')}</div>
          <div class="search-tabs pf-ranges" role="group" aria-label="Show">
            <button type="button" data-mode="value" title="What your holdings were worth, against the money you invested">Value</button>
            <button type="button" data-mode="gain" title="Only what you earned: value less the money invested">Gain</button>
            <button type="button" class="icon-btn pf-expand" data-act="expand" aria-pressed="false" aria-label="Full screen" title="Full screen (Esc to leave)">${EXPAND}</button>
          </div>
          <div class="search-tabs pf-ranges" role="group" aria-label="Compare with">${BENCHMARKS.map(
            (b) => `<button type="button" data-benchmark="${b.symbol}" title="What the same money would be worth in the ${b.name}, bought and sold on the days you traded">vs ${b.name}</button>`,
          ).join('')}</div>
        </div>
        <div class="pf-period" hidden><span class="pt-field">From<span class="pf-from"></span></span><span class="pt-field">To<span class="pf-to"></span></span></div>
        <p class="pf-readout"></p>
        <div class="pf-plot">
          <canvas class="pf-canvas" aria-label="Portfolio value over time"></canvas>
          <p class="pf-loading" role="status" hidden>Loading prices…</p>
        </div>
        <div class="pf-legend"></div>
      </section>
      ${section('holdings', 'Holdings', '<ul class="pt-list" data-list="holdings"></ul>', `<button type="button" class="btn pf-all pf-gain-view" data-act="gain-view"><b></b><span></span>${SWAP}</button><button type="button" class="btn pf-all" data-act="sort" aria-haspopup="menu"></button><button type="button" class="icon-btn pf-alert" data-act="alert" title="Alert on the portfolio…" aria-label="Alert on the portfolio">${BELL}</button>`)}
      ${section('form', 'Record a trade', `<form class="pt-ticket" novalidate>
        <div class="pt-head">
          <div class="pf-symbol">
            <input name="symbol" autocomplete="off" spellcheck="false" autocapitalize="characters" aria-label="Symbol"
              role="combobox" aria-autocomplete="list" aria-controls="pf-suggest" aria-expanded="false" />
            <ul class="pf-suggest" id="pf-suggest" role="listbox" hidden></ul>
          </div>
          <span class="pt-last"></span>
        </div>
        <div class="pt-sides" role="radiogroup" aria-label="Side">
          <button type="button" data-side="buy" role="radio">Bought</button>
          <button type="button" data-side="sell" role="radio">Sold</button>
        </div>
        <div class="pt-fields">
          <label>Quantity<input name="qty" type="text" inputmode="decimal" autocomplete="off" /></label>
          <label>Price<input name="price" type="text" inputmode="decimal" autocomplete="off" /></label>
          <div class="pt-field">Date<span class="pf-date"></span></div>
          <label>Fee<input name="fee" type="text" inputmode="decimal" autocomplete="off" placeholder="0" /></label>
          <label class="pf-place" hidden>Portfolio<select name="portfolio"></select></label>
        </div>
        <p class="pt-cost"></p>
        <button class="btn primary pt-submit" type="submit"></button>
        <div class="pf-links">
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          <button type="button" class="btn" data-act="chart">Open chart</button>
          <button type="button" class="btn" data-act="move" aria-haspopup="menu"></button>
          <button type="button" class="btn pf-warn" data-act="delete"></button>
          <button type="button" class="btn pf-warn" data-act="remove"></button>
        </div>
      </form>`)}
      ${section('trades', 'Trades', '<ul class="pt-list" data-list="trades"></ul>', '<button type="button" class="btn pf-all" data-act="all-trades" hidden>All trades</button>')}
      ${section(
        'statement',
        'Statement',
        `<div class="pt-account pf-statement"></div><ul class="pt-list" data-list="statement"></ul>
        <p class="pf-note">Dividends and interest aren’t included.</p>`,
        '<select class="pf-statement-period" aria-label="Period"></select><button type="button" class="btn pf-all" data-act="statement-csv">CSV</button>',
      )}`;
    root.querySelector('.pf-statement-period')!.addEventListener('change', (e) => {
      this.statementPeriod = (e.target as HTMLSelectElement).value;
      write(KEYS.statement, this.statementPeriod);
      this.update();
    });
    this.chart = new PortfolioChart(root.querySelector('.pf-canvas')!, root.querySelector('.pf-readout')!, root.querySelector('.pf-legend')!, this.range);
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.record();
    });
    this.form.addEventListener('input', (e) => {
      if ((e.target as HTMLElement).getAttribute('name') === 'symbol') {
        this.suggest();
      } else {
        this.renderForm();
      }
    });
    this.form.querySelector('select')!.addEventListener('change', (e) => {
      this.place = (e.target as HTMLSelectElement).value;
      this.renderForm();
    });
    const symbol = this.field('symbol');
    symbol.addEventListener('focus', () => symbol.select());
    symbol.addEventListener('keydown', (e) => this.onSymbolKey(e));
    symbol.addEventListener('blur', () => setTimeout(() => this.closeSuggestions(true), 150));
    const priceField = this.field('price');
    priceField.addEventListener('focus', () => {
      if (priceField.value === '') {
        priceField.value = priceField.placeholder;
      }
    });
    root.addEventListener('click', (e) => this.onClick(e));
    this.dragToReorder(root.querySelector<HTMLUListElement>('[data-list=holdings]')!);
    new ResizeObserver(() => this.chart.draw()).observe(root.querySelector('.pf-canvas')!);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.full) {
        this.setFull(false);
      }
    });
    root.querySelector('.pf-date')!.replaceWith(this.date.el);
    this.date.value = dateInput(Date.now());
    root.querySelector('.pf-from')!.replaceWith(this.periodFrom.el);
    root.querySelector('.pf-to')!.replaceWith(this.periodTo.el);
    const saved = read<{ from?: string; to?: string }>(KEYS.portfolioPeriod);
    this.periodTo.value = saved?.to ?? dateInput(Date.now());
    this.periodFrom.value = saved?.from ?? dateInput(Date.now() - 182 * DAY);
    this.applyCollapsed();
  }

  private applyCollapsed() {
    for (const el of this.root.querySelectorAll<HTMLElement>('.pf-section')) {
      const folded = !!this.collapsed[el.dataset.section as SectionName];
      el.classList.toggle('collapsed', folded);
      el.querySelector('[data-toggle]')!.setAttribute('aria-expanded', String(!folded));
      for (const body of el.querySelectorAll<HTMLElement>(':scope > :not(header)')) {
        body.hidden = folded;
      }
    }
  }

  private setCollapsed(name: SectionName, folded: boolean) {
    this.collapsed = { ...this.collapsed, [name]: folded };
    write(KEYS.portfolioCollapsed, this.collapsed);
    this.applyCollapsed();
    this.update();
  }

  private periodChanged() {
    if (this.periodFrom.value > this.periodTo.value) {
      [this.periodFrom.value, this.periodTo.value] = [this.periodTo.value, this.periodFrom.value];
    }
    write(KEYS.portfolioPeriod, { from: this.periodFrom.value, to: this.periodTo.value });
    this.update();
  }

  private get period() {
    const day = (s: string) => {
      const [y, m, d] = s.split('-').map(Number);
      return Date.UTC(y, m - 1, d);
    };
    return { from: day(this.periodFrom.value), to: day(this.periodTo.value) };
  }

  private get full() {
    return this.root.querySelector('.pf-chart')!.classList.contains('full');
  }

  private setFull(on: boolean) {
    this.root.querySelector('.pf-chart')!.classList.toggle('full', on);
    const button = this.root.querySelector<HTMLElement>('[data-act=expand]')!;
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    button.title = on ? 'Leave full screen (Esc)' : 'Full screen (Esc to leave)';
    button.innerHTML = on ? SHRINK : EXPAND;
  }

  private showHistory(symbol: string) {
    this.history = symbol;
    if (this.collapsed.trades) {
      this.setCollapsed('trades', false);
    }
    this.render();
    this.root.querySelector('[data-section=trades]')!.scrollIntoView({ block: 'start' });
  }

  private showForm() {
    if (this.collapsed.form) {
      this.setCollapsed('form', false);
    }
    this.root.querySelector('[data-section=form]')!.scrollIntoView({ block: 'nearest' });
  }

  private get form() {
    return this.root.querySelector<HTMLFormElement>('.pt-ticket')!;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private get portfolios(): Portfolio[] {
    const stored = this.opts.portfolios();
    const first = stored.find((p) => p.id === FIRST) ?? { id: FIRST, name: FIRST_NAME };
    return [first, ...stored.filter((p) => p.id !== FIRST)];
  }

  // The one shown, or null for all of them together.
  private get shown(): Portfolio | null {
    const all = this.portfolios;
    return all.length === 1 ? all[0] : (all.find((p) => p.id === this.view) ?? null);
  }

  private within(trades: Trade[], portfolio: string) {
    const here = new Set(
      inKnownPortfolios(trades, this.opts.portfolios())
        .filter((t) => (t.portfolio || FIRST) === portfolio)
        .map((t) => t.id),
    );
    return trades.filter((t) => here.has(t.id));
  }

  private visible() {
    const trades = this.opts.trades();
    const id = this.shown?.id;
    if (id === undefined) {
      return trades;
    }
    const from = [trades, this.opts.portfolios(), id];
    if (!same(from, this.visibleFrom)) {
      this.visibleFrom = from;
      this.visibleTrades = this.within(trades, id);
    }
    return this.visibleTrades;
  }

  private placeOf(trade: Trade) {
    return this.portfolios.find((p) => p.id === trade.portfolio)?.id ?? FIRST;
  }

  private show(portfolio: string) {
    this.view = portfolio;
    write(KEYS.portfolioShown, portfolio);
    this.history = null;
    this.edit(null);
  }

  private openPortfolios(button: HTMLElement) {
    const all = this.portfolios;
    const { shown } = this;
    const worth = (trades: Trade[]) => money(valuate(holdingsOf(this.opts.shares(trades)), (s) => this.quote(s)).value);
    const trades = this.opts.trades();
    const r = button.getBoundingClientRect();
    const items: MenuItem[] = all.map((p) => ({
      label: p.name,
      hint: worth(this.within(trades, p.id)),
      checked: p.id === shown?.id,
      action: () => this.show(p.id),
    }));
    if (all.length > 1) {
      items.unshift({ label: 'All portfolios', hint: worth(trades), checked: !shown, action: () => this.show(ALL) });
    }
    items.push('separator', { label: 'New portfolio…', action: () => void this.create() });
    if (shown) {
      items.push({ label: `Rename ${shown.name}…`, action: () => void this.rename(shown) });
    }
    if (shown && shown.id !== FIRST) {
      items.push({ label: `Delete ${shown.name}`, danger: true, action: () => this.deletePortfolio(shown) });
    }
    showContextMenu(r.left, r.bottom + 4, items);
  }

  private putPortfolio(portfolio: Portfolio) {
    const stored = this.opts.portfolios();
    const known = stored.some((p) => p.id === portfolio.id);
    this.opts.savePortfolios(known ? stored.map((p) => (p.id === portfolio.id ? portfolio : p)) : [...stored, portfolio]);
    this.update();
  }

  private async create() {
    const name = await this.opts.prompt('Name the new portfolio');
    if (name) {
      const id = newTradeId();
      this.putPortfolio({ id, name: name.slice(0, MAX_NAME) });
      this.show(id);
    }
  }

  private async rename(portfolio: Portfolio) {
    const name = await this.opts.prompt('Rename the portfolio', portfolio.name);
    if (name) {
      this.putPortfolio({ id: portfolio.id, name: name.slice(0, MAX_NAME) });
    }
  }

  // Its trades stay as they are and count in the first portfolio, so undoing it puts them back.
  private deletePortfolio(portfolio: Portfolio) {
    const count = this.within(this.opts.trades(), portfolio.id).length;
    this.opts.savePortfolios(this.opts.portfolios().filter((p) => p.id !== portfolio.id));
    this.edit(null);
    const moved = count ? `. ${count === 1 ? 'Its trade is' : `Its ${count} trades are`} in ${this.portfolios[0].name}` : '';
    undoToast(`Deleted ${portfolio.name}${moved}`, () => {
      this.putPortfolio(portfolio);
      this.edit(null);
    });
  }

  private openMove(button: HTMLElement) {
    const { symbol, shown } = this;
    const r = button.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, [
      { heading: `Move ${tickerOf(symbol)} to` },
      ...this.portfolios.filter((p) => p.id !== shown?.id).map((p) => ({ label: p.name, action: () => this.move(symbol, p) })),
    ]);
  }

  // Every trade of the symbol goes at once: a purchase can't leave the sales that closed it.
  private move(symbol: string, to: Portfolio) {
    const from = new Map(
      this.visible()
        .filter((t) => t.symbol === symbol && this.placeOf(t) !== to.id)
        .map((t) => [t.id, this.placeOf(t)]),
    );
    if (!from.size) {
      return;
    }
    this.opts.save(this.opts.trades().map((t) => (from.has(t.id) ? { ...t, portfolio: to.id } : t)));
    this.update();
    undoToast(`Moved ${from.size === 1 ? 'a' : from.size} ${tickerOf(symbol)} trade${from.size === 1 ? '' : 's'} to ${to.name}`, () => {
      this.opts.save(this.opts.trades().map((t) => (from.has(t.id) ? { ...t, portfolio: from.get(t.id)! } : t)));
      this.update();
    });
  }

  private held(symbol: string, trades: Trade[]) {
    return holdingsOf(this.opts.shares(trades)).find((h) => h.symbol === symbol);
  }

  private quote(symbol: string): Quote | undefined {
    const q = this.quotes.get(symbol);
    if (q || symbol !== this.opts.symbol()) {
      return q;
    }
    const last = this.opts.chartPrice();
    return last === undefined ? undefined : { price: last };
  }

  update() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  symbolChanged() {
    if (!this.editing) {
      this.edit(null);
    }
  }

  private get symbol() {
    return this.target ?? this.opts.symbol();
  }

  private edit(symbol: string | null, trade: Trade | null = null) {
    this.target = symbol;
    this.editing = trade;
    this.cancelConfirm();
    this.side = trade?.side ?? 'buy';
    this.place = trade ? this.placeOf(trade) : (this.shown?.id ?? FIRST);
    this.field('qty').value = trade ? String(trade.qty) : '';
    this.field('price').value = trade ? String(trade.price) : '';
    this.field('fee').value = trade?.fee ? String(trade.fee) : '';
    this.date.value = dateInput(trade?.time ?? Date.now());
    this.field('symbol').value = tickerOf(this.symbol);
    this.update();
  }

  private render() {
    const { shown } = this;
    const trades = this.visible();
    const shares = this.opts.shares(trades);
    const holdings = holdingsOf(shares);
    this.watchPrices(shown ? holdingsOf(this.opts.shares(this.opts.trades())) : holdings);
    setText(this.root.querySelector('.pf-pick strong')!, shown?.name ?? 'All portfolios');
    const v = valuate(holdings, (s) => this.quote(s), lotsOf(shares));
    const realised = [...realisedOf(shares).values()].reduce((n, g) => n + g, 0);
    const before = v.value - v.today;
    const summary = this.root.querySelector<HTMLElement>('.pt-account')!;
    summary.hidden = trades.length === 0;
    const figure = (name: string, label: string, title: string, amount: string, cls = '', pct = '', note = '') => {
      const el = summary.querySelector<HTMLElement>(`[data-figure=${name}]`)!;
      el.title = title;
      const [head, figure, foot] = el.children as HTMLCollectionOf<HTMLElement>;
      setText(head, label);
      setText(figure, amount);
      figure.className = cls;
      setText(foot, pct || note);
      foot.className = pct ? cls : '';
      foot.hidden = !pct && !note;
    };
    const fees = feesOf(trades);
    figure('value', 'Value', 'What your holdings are worth now', money(v.value));
    figure('gain', 'Open gain', 'On what you still hold: its value against what you paid', signedMoney(v.gain), tone(v.gain), percent(v.gainPct));
    figure('realised', 'Realised', 'Gains and losses locked in by your sales, before fees', signedMoney(realised), tone(realised), '', fees ? `fees ${money(fees)}` : '');
    figure('day', 'Day', 'Your holdings’ change over the latest session, or the last 24 hours for crypto', signedMoney(v.today), tone(v.today), before > 0 ? percent((v.today / before) * 100) : '');
    setText(this.root.querySelector('[data-section=holdings] .pt-count')!, holdings.length ? String(holdings.length) : '');
    const list = this.root.querySelector<HTMLUListElement>('[data-list=holdings]')!;
    const sortButton = this.root.querySelector<HTMLElement>('[data-act=sort]')!;
    const sortLabel = SORTS.find(([k]) => k === this.sort.key)![1];
    const manual = this.sort.key === 'manual';
    setText(sortButton, manual ? sortLabel : `${sortLabel} ${this.sort.dir === 1 ? '↑' : '↓'}`);
    sortButton.title = manual
      ? 'Holdings in the order you dragged them into'
      : `Holdings ordered by ${sortLabel.toLowerCase()}, ${this.sort.dir === 1 ? 'lowest' : 'highest'} first. Drag one to order them yourself.`;
    sortButton.hidden = holdings.length < 2;
    const figures = new Map(v.rows.map((r) => [r.symbol, this.gainOf(r, shares)]));
    this.renderGainView(v.rows, figures);
    if (!this.dragged) {
      this.renderHoldings(list, v.rows, figures);
    }
    list.classList.toggle('empty', holdings.length === 0);
    this.renderShort(shares);
    this.renderTrades(trades);
    this.renderStatement(trades);
    this.renderForm();
    void this.renderHistory(shares);
  }

  // Rows are updated in place: replacing them on every tick makes Safari's scroll jump.
  private renderHoldings(list: HTMLUListElement, rows: HoldingValue[], figures: Map<string, number | null | undefined>) {
    const old = new Map([...list.querySelectorAll<HTMLLIElement>('li[data-symbol]')].map((li) => [li.dataset.symbol!, li]));
    let at: Element | null = list.firstElementChild;
    for (const r of this.ordered(rows)) {
      let li = old.get(r.symbol);
      old.delete(r.symbol);
      if (!li) {
        li = document.createElement('li');
        li.dataset.symbol = r.symbol;
        li.draggable = true;
        li.innerHTML =
          `<span class="pt-main"><strong>${escapeHtml(tickerOf(r.symbol))}</strong><small></small></span>` +
          '<span class="pf-value"><span></span><small></small></span>';
      }
      li.classList.toggle('active', r.symbol === this.symbol);
      const [detail, value, gain] = li.querySelectorAll('.pt-main small, .pf-value span, .pf-value small');
      setText(detail, `${qtyText(r.qty)} @ ${price(r.cost)} · ${r.share.toFixed(1)}%`);
      setText(value, money(r.value));
      const cell = this.gainCell(figures.get(r.symbol), r);
      setText(gain, cell.text);
      gain.className = cell.tone;
      if (li === at) {
        at = li.nextElementSibling;
      } else {
        list.insertBefore(li, at);
      }
    }
    for (const li of old.values()) {
      li.remove();
    }
  }

  private ordered<T extends { symbol: string; value: number; gain: number; gainPct: number }>(rows: T[]) {
    const { key, dir } = this.sort;
    const ticker = (r: T) => tickerOf(r.symbol);
    if (key === 'manual') {
      const at = (r: T) => {
        const i = this.order.indexOf(r.symbol);
        return i < 0 ? Infinity : i;
      };
      return [...rows].sort((a, b) => at(a) - at(b) || b.value - a.value);
    }
    return [...rows].sort((a, b) => dir * (key === 'symbol' ? ticker(a).localeCompare(ticker(b)) : a[key] - b[key]) || ticker(a).localeCompare(ticker(b)));
  }

  private dragToReorder(list: HTMLUListElement) {
    const symbols = () => [...list.querySelectorAll<HTMLElement>('li[data-symbol]')].map((li) => li.dataset.symbol!);
    let before = '';
    list.addEventListener('dragstart', (e) => {
      this.dragged = (e.target as HTMLElement).closest('li');
      if (!this.dragged || !e.dataTransfer) {
        return;
      }
      before = symbols().join();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', tickerOf(this.dragged.dataset.symbol!));
      this.dragged.classList.add('dragging');
    });
    list.addEventListener('dragover', (e) => {
      const row = (e.target as HTMLElement).closest('li');
      if (!this.dragged) {
        return;
      }
      e.preventDefault();
      if (!row || row === this.dragged) {
        return;
      }
      const box = row.getBoundingClientRect();
      if (e.clientY > box.top + box.height / 2) {
        row.after(this.dragged);
      } else {
        row.before(this.dragged);
      }
    });
    list.addEventListener('drop', (e) => e.preventDefault());
    list.addEventListener('dragend', () => {
      if (!this.dragged) {
        return;
      }
      this.dragged.classList.remove('dragging');
      this.dragged = null;
      const order = symbols();
      if (order.join() !== before) {
        this.order = order;
        this.sort = { key: 'manual', dir: 1 };
        write(KEYS.holdingsOrder, order);
        write(KEYS.holdingsSort, this.sort);
      }
      this.render();
    });
  }

  private openSort(button: HTMLElement) {
    const r = button.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, [
      { heading: 'Order holdings by' },
      ...SORTS.filter(([key]) => key !== 'manual' || this.order.length).map(([key, label]) => {
        const on = this.sort.key === key;
        return {
          label: on && key !== 'manual' ? `${label} ${this.sort.dir === 1 ? '↑' : '↓'}` : label,
          checked: on,
          action: () => {
            this.sort = on ? { key, dir: this.sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'symbol' ? 1 : -1 };
            write(KEYS.holdingsSort, this.sort);
            this.render();
          },
        };
      }),
    ]);
  }

  private statement(trades: Trade[]) {
    const periods = statementPeriods(trades);
    const period = periods.includes(this.statementPeriod) ? this.statementPeriod : periods[0];
    return { periods, period, statement: statementOf(trades, salesOf(this.opts.shares(trades)), period) };
  }

  private renderStatement(trades: Trade[]) {
    this.root.querySelector<HTMLElement>('[data-section=statement]')!.hidden = trades.length === 0;
    if (trades.length === 0 || this.collapsed.statement) {
      return;
    }
    const from = [this.opts.shares(trades), this.statementPeriod];
    if (same(from, this.statementFrom)) {
      return;
    }
    this.statementFrom = from;
    const { periods, period, statement } = this.statement(trades);
    const pick = this.root.querySelector<HTMLSelectElement>('.pf-statement-period')!;
    setHtml(pick, periods.map((p) => `<option value="${p}">${periodLabel(p)}</option>`).join(''));
    pick.value = period;
    const sum = (label: string, amount: number, signed = true) =>
      `<div><small>${label}</small><strong class="${signed ? tone(amount) : ''}">${signed ? signedMoney(amount) : money(amount)}</strong></div>`;
    setHtml(
      this.root.querySelector('.pf-statement')!,
      sum('Realised', statement.realised) + sum('Fees', statement.fees, false) + sum('Net', statement.net),
    );
    setHtml(
      this.root.querySelector('[data-list=statement]')!,
      statement.lines
        .map(({ trade: t, amount, cost, gain }) => {
          const label = t.side === 'buy' ? 'Bought' : 'Sold';
          const result = gain === undefined ? '' : `<small class="${tone(gain)}">${signedMoney(gain)}</small>`;
          return (
            `<li data-trade="${escapeHtml(t.id)}"${cost === undefined ? '' : ` title="Cost ${money(cost)}"`}><span class="pt-main">` +
            `<strong>${escapeHtml(tickerOf(t.symbol))} <span class="pf-side ${t.side}">${label}</span></strong>` +
            `<small>${shortDay.format(t.time)} · ${qtyText(t.qty)} × ${price(t.price)}${t.fee ? ` · fee ${money(t.fee)}` : ''}</small></span>` +
            `<span class="pf-value"><span>${money(amount)}</span>${result}</span></li>`
          );
        })
        .join(''),
    );
  }

  private downloadStatement() {
    const { period, statement } = this.statement(this.visible());
    const header = ['Date', 'Symbol', 'Side', 'Quantity', 'Price', 'Amount', 'Cost', 'Gain', 'Fee'];
    const dollars = (v: number | undefined) => (v === undefined ? '' : v.toFixed(2));
    const rows = statement.lines.map(({ trade: t, amount, cost, gain }) => [
      dateInput(t.time),
      tickerOf(t.symbol),
      t.side,
      String(t.qty),
      String(t.price),
      dollars(amount),
      dollars(cost),
      dollars(gain),
      dollars(t.fee ?? 0),
    ]);
    download(`tickr-statement-${period}.csv`, new Blob([toCsv(header, rows)], { type: 'text/csv' }));
  }

  // The form refuses a sale larger than what's held, but another device or a program can still leave one by moving or
  // deleting its purchase.
  private renderShort(shares: Trade[]) {
    const [sale] = ledgerProblems(shares);
    const button = this.root.querySelector<HTMLElement>('.pf-short')!;
    button.hidden = !sale;
    if (sale) {
      const where = this.portfolios.find((p) => p.id === this.placeOf(sale))!.name;
      button.dataset.trade = sale.id;
      setText(
        button,
        `${where} held less than the ${qtyText(sale.qty)} ${tickerOf(sale.symbol)} sold on ${dayHeading(sale.time)}, so only what it held counts in the gains. Tap to change it.`,
      );
    }
  }

  private renderTrades(trades: Trade[]) {
    const list = this.root.querySelector<HTMLUListElement>('[data-list=trades]')!;
    if (this.history && !trades.some((t) => t.symbol === this.history)) {
      this.history = null;
    }
    const from = [this.opts.shares(trades), this.history, this.shown?.id, this.opts.portfolios(), this.editing?.id, new Date().getFullYear()];
    if (same(from, this.tradesFrom)) {
      return;
    }
    this.tradesFrom = from;
    const realised = realisedOf(this.opts.shares(trades));
    const shown = this.history ? trades.filter((t) => t.symbol === this.history) : trades;
    const head = this.root.querySelector('[data-section=trades]')!;
    setText(head.querySelector('.pf-sec-title')!, this.history ? `${tickerOf(this.history)} trades` : 'Trades');
    setText(head.querySelector('.pt-count')!, shown.length ? String(shown.length) : '');
    head.querySelector<HTMLElement>('[data-act=all-trades]')!.hidden = !this.history;
    const names = this.shown ? null : new Map(this.portfolios.map((p) => [p.id, p.name]));
    let day = '';
    setHtml(
      list,
      [...shown]
        .sort((a, b) => b.time - a.time)
        .map((t) => {
          const heading = dayHeading(t.time);
          const head = heading === day ? '' : `<li class="pf-day" role="presentation">${heading}</li>`;
          day = heading;
          return (
            head +
            `<li data-trade="${escapeHtml(t.id)}"${this.editing?.id === t.id ? ' class="active"' : ''}>` +
            `<span class="pt-main"><strong>${escapeHtml(tickerOf(t.symbol))} <span class="pf-side ${t.side}">${t.side === 'buy' ? 'Bought' : 'Sold'}</span></strong>` +
            `<small>${qtyText(t.qty)} × ${price(t.price)}${t.fee ? ` · fee ${money(t.fee)}` : ''}${names ? ` · ${escapeHtml(names.get(this.placeOf(t))!)}` : ''}</small></span>` +
            `<span class="pf-value"><span>${money(t.qty * t.price + (t.side === 'buy' ? 1 : -1) * (t.fee ?? 0))}</span>` +
            (t.side === 'sell' ? `<small class="${tone(realised.get(t.id) ?? 0)}">${signedMoney(realised.get(t.id) ?? 0)}</small>` : '') +
            `</span></li>`
          );
        })
        .join(''),
    );
    list.classList.toggle('empty', shown.length === 0);
  }

  private async renderHistory(trades: Trade[]) {
    const section = this.root.querySelector<HTMLElement>('.pf-chart')!;
    section.hidden = trades.length === 0;
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-range], [data-mode], [data-benchmark]')) {
      const on = b.dataset.range === this.range || b.dataset.mode === this.mode || (!!this.benchmark && b.dataset.benchmark === this.benchmark.symbol);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    if (!trades.length) {
      return;
    }
    const now = Date.now();
    const first = Math.min(...trades.map((t) => t.time));
    const days = Math.min(MAX_DAYS, Math.ceil((now - first) / DAY) + 3);
    const benchmark = this.benchmark?.symbol;
    const symbols = [...new Set([...trades.map((t) => t.symbol), ...(benchmark ? [benchmark] : [])])];
    this.chart.benchmark = this.benchmark?.name ?? '';
    this.root.querySelector<HTMLElement>('.pf-period')!.hidden = this.range !== 'Custom';
    const key = `${Math.floor(now / 60_000)}|${JSON.stringify(trades)}|${this.range}|${this.mode}|${benchmark}|${this.periodFrom.value}|${this.periodTo.value}`;
    const stale = symbols.filter((s) => {
      const c = this.closes.get(s);
      return !c || now - c.at > CLOSES_MS || c.days < days;
    });
    const short = INTRADAY[this.range];
    const staleShort = short
      ? symbols.filter((s) => {
          const c = this.intraday.get(`${s}|${short.interval}`);
          return !c || now - c.at > INTRADAY_MS;
        })
      : [];
    const week = this.gainView === 'week' && short !== INTRADAY['1W'] ? INTRADAY['1W']! : null;
    const staleWeek = week
      ? holdingsOf(this.opts.shares(trades)).map((h) => h.symbol).filter((s) => {
          const c = this.intraday.get(`${s}|${week.interval}`);
          return !c || now - c.at > INTRADAY_MS;
        })
      : [];
    if (key === this.historyKey && !stale.length && !staleShort.length && !staleWeek.length) {
      return;
    }
    this.historyKey = key;
    const signature = hash(JSON.stringify([trades, benchmark]));
    const live = new Map(symbols.flatMap((s): [string, number][] => {
      const p = this.quote(s)?.price;
      return p === undefined ? [] : [[s, p]];
    }));
    const intradayOf = (s: string) => (short ? this.intraday.get(`${s}|${short.interval}`)?.bars : undefined);
    const draw = () => {
      const daily = (s: string) => this.closes.get(s)?.bars ?? [];
      if (short) {
        const closes = new Map(
          symbols.map((s) => {
            const bars = intradayOf(s) ?? [];
            const start = bars[0]?.time ?? Infinity;
            return [s, [...daily(s).filter((b) => b.time + DAY <= start), ...bars]];
          }),
        );
        const points = history(trades, closes, now, short.step, rangeStart(this.range, now) - short.step, live, benchmark);
        this.chart.set(points, this.range, this.mode, this.period, short.step);
        return;
      }
      const points = history(trades, new Map(symbols.map((s) => [s, daily(s)])), now, DAY, -Infinity, live, benchmark);
      write(KEYS.portfolioHistory, { signature, points });
      this.chart.set(points, this.range, this.mode, this.period);
    };
    const loading = this.root.querySelector<HTMLElement>('.pf-loading')!;
    loading.hidden = !symbols.some((s) => (short ? !intradayOf(s) : !this.closes.has(s)));
    if (symbols.every((s) => this.closes.has(s)) || short) {
      draw();
    } else {
      const saved = read<{ signature: number; points: HistoryPoint[] }>(KEYS.portfolioHistory);
      if (saved?.signature === signature && Array.isArray(saved.points)) {
        this.chart.set(saved.points, this.range, this.mode, this.period);
        loading.hidden = true;
      }
    }
    await Promise.all([
      ...stale.map((s) =>
        this.request(`1d|${s}`, () =>
          this.opts.bars(s, '1d', days).then((bars) => this.closes.set(s, { at: Date.now(), days, bars })),
        ),
      ),
      ...staleShort.map((s) => this.loadIntraday(s, short!)),
      ...staleWeek.map((s) => this.loadIntraday(s, week!)),
    ]);
    if (key !== this.historyKey) {
      return;
    }
    loading.hidden = true;
    draw();
    if (staleWeek.length) {
      this.update();
    }
  }

  private loadIntraday(symbol: string, { interval, limit }: { interval: string; limit: number }) {
    const key = `${symbol}|${interval}`;
    return this.request(`${interval}|${symbol}`, () =>
      this.opts
        .bars(symbol, interval, limit)
        .then((bars) => this.intraday.set(key, { at: Date.now(), bars }))
        // A failure is kept as no bars, so it is asked again only once the minute is up.
        .catch(() => this.intraday.set(key, { at: Date.now(), bars: [] })),
    );
  }

  private request(key: string, load: () => Promise<unknown>) {
    let pending = this.requests.get(key);
    if (!pending) {
      pending = load()
        .then(() => {})
        .catch(() => {})
        .finally(() => this.requests.delete(key));
      this.requests.set(key, pending);
    }
    return pending;
  }

  // null in the quantity view; undefined while its closes are on their way.
  private gainOf(r: HoldingValue, shares: Trade[]) {
    if (this.gainView === 'all') {
      return r.gain;
    }
    if (this.gainView === 'day') {
      return r.today;
    }
    if (this.gainView === 'qty') {
      return null;
    }
    const { interval, step } = INTRADAY['1W']!;
    const from = Date.now() - WEEK_MS;
    const hourly = this.intraday.get(`${r.symbol}|${interval}`)?.bars;
    const base = hourly && rangeBase(hourly, this.closes.get(r.symbol)?.bars ?? [], from, step);
    const lots = lotsOf(shares).get(r.symbol);
    return base === undefined || !lots ? undefined : changeSince(lots, r.price, rangeOpen(from, step), base);
  }

  private gainCell(figure: number | null | undefined, r: HoldingValue) {
    if (figure === null) {
      return { text: `${qtyText(r.qty)} × ${price(r.price)}`, tone: '' };
    }
    if (figure === undefined) {
      return { text: '—', tone: '' };
    }
    const before = r.value - figure;
    return { text: `${signedMoney(figure)} · ${percent(before > 0 ? (figure / before) * 100 : 0)}`, tone: tone(figure) };
  }

  private renderGainView(rows: HoldingValue[], figures: Map<string, number | null | undefined>) {
    const view = GAIN_VIEWS.find((v) => v.key === this.gainView)!;
    const known = [...figures.values()].filter((f): f is number => typeof f === 'number');
    const total = known.reduce((n, f) => n + f, 0);
    const button = this.root.querySelector<HTMLElement>('.pf-gain-view')!;
    button.title = `${view.title}. Click for the next view.`;
    button.hidden = rows.length === 0;
    const [sum, label] = button.children as HTMLCollectionOf<HTMLElement>;
    sum.hidden = known.length === 0;
    sum.className = tone(total);
    setText(sum, signedMoney(total));
    setText(label, view.label);
  }

  private watchPrices(holdings: Holding[]) {
    const benchmark = this.benchmark ? [this.benchmark.symbol] : [];
    const symbols = [...new Set([this.opts.symbol(), this.symbol, ...holdings.map((h) => h.symbol), ...benchmark])].sort();
    const key = symbols.join(',');
    if (key === this.watchKey) {
      return;
    }
    this.watchKey = key;
    this.unwatch();
    this.unwatch = this.opts.watch(symbols, (t) => {
      this.quotes.set(t.symbol, { price: t.price, change: t.change, time: t.time });
      this.update();
    });
  }

  // The day typed in: today keeps the moment it's entered, so the day's trades stay in order; another day is noon.
  private enteredTime(): number | null {
    const value = this.date.value;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) {
      return null;
    }
    if (this.editing && value === dateInput(this.editing.time)) {
      return this.editing.time;
    }
    if (value === dateInput(Date.now())) {
      return Date.now();
    }
    const t = new Date(+m[1], +m[2] - 1, +m[3], 12).getTime();
    return t > Date.now() ? null : t;
  }

  private defaultPrice(symbol: string): number | undefined {
    const day = this.date.value;
    if (!day || day === dateInput(Date.now())) {
      return this.quote(symbol)?.price;
    }
    return this.closeOn(symbol, day);
  }

  private closeOn(symbol: string, day: string): number | undefined {
    const [y, m, d] = day.split('-').map(Number);
    const target = Date.UTC(y, m - 1, d) / DAY;
    const days = Math.min(MAX_DAYS, Math.ceil(Date.now() / DAY - target) + 7);
    const held = this.closes.get(symbol);
    if (!held || held.days < days) {
      if (!this.loadingCloses.has(symbol) && Date.now() - (this.closesFailed.get(symbol) ?? 0) > INTRADAY_MS) {
        this.loadingCloses.add(symbol);
        void this.opts
          .bars(symbol, '1d', days)
          .then((bars) => this.closes.set(symbol, { at: Date.now(), days, bars }))
          .catch(() => this.closesFailed.set(symbol, Date.now()))
          .finally(() => {
            this.loadingCloses.delete(symbol);
            this.update();
          });
      }
      return undefined;
    }
    let close: number | undefined;
    for (const bar of held.bars) {
      if (Math.floor(bar.time / DAY) > target) {
        break;
      }
      close = bar.close;
    }
    return close;
  }

  private entered(symbol: string): { qty: number; price: number; time: number; fee?: number } | null {
    const qty = parseDecimal(this.field('qty').value);
    const typed = this.field('price').value.trim();
    const at = typed === '' ? this.defaultPrice(symbol) : parseDecimal(typed);
    const feeText = this.field('fee').value.trim();
    const fee = feeText === '' ? 0 : parseDecimal(feeText);
    const time = this.enteredTime();
    if (!(qty > 0) || at === undefined || !(at >= 0) || !Number.isFinite(at) || time === null || !(fee >= 0)) {
      return null;
    }
    return { qty, price: at, time, ...(fee > 0 ? { fee } : {}) };
  }

  private renderForm() {
    const symbol = this.symbol;
    const ticker = tickerOf(symbol);
    const last = this.quote(symbol)?.price;
    const trades = this.opts.trades();
    const others = this.editing ? trades.filter((t) => t.id !== this.editing!.id) : trades;
    const { portfolios } = this;
    const place = portfolios.find((p) => p.id === this.place)?.id ?? FIRST;
    const held = this.held(symbol, this.within(others, place));
    const select = this.form.querySelector('select')!;
    setHtml(select, portfolios.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join(''));
    select.value = place;
    select.parentElement!.hidden = portfolios.length === 1;
    const input = this.field('symbol');
    if (document.activeElement !== input) {
      input.value = ticker;
    }
    setText(this.root.querySelector('.pt-last')!, last === undefined ? '' : price(last));
    const fallback = this.defaultPrice(symbol);
    this.field('price').placeholder = fallback === undefined ? '' : String(fallback);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-side]')) {
      const on = b.dataset.side === this.side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    const trade = this.entered(symbol);
    const selling = this.side === 'sell';
    const shares = trade ? this.opts.shares([{ id: '', symbol, side: this.side, ...trade }])[0].qty / trade.qty : 1;
    const available = trade ? heldBefore(this.opts.shares(this.within(trades, place)), symbol, trade.time, this.editing?.id) / shares : (held?.qty ?? 0);
    const id = this.editing?.id ?? '';
    const broken = trade ? this.breaks(trades, [...others, { id, symbol, side: this.side, ...trade, portfolio: place }]) : null;
    const tooMany = !!broken;
    setText(this.root.querySelector('.pt-cost')!, this.note(symbol, place, held, trade, broken, available, id));
    const submit = this.root.querySelector<HTMLButtonElement>('.pt-submit')!;
    setText(submit, this.editing ? 'Save trade' : `Record ${selling ? 'sale' : 'purchase'}${trade ? ` of ${qtyText(trade.qty)} ${ticker}` : ''}`);
    submit.classList.toggle('sell', selling);
    submit.disabled = !trade || tooMany || foreignQuote(symbol) !== null;
    setText(this.root.querySelector('[data-section=form] .pf-sec-title')!, this.editing ? `Edit ${ticker} trade` : 'Record a trade');
    this.root.querySelector<HTMLElement>('[data-act=cancel]')!.hidden = !this.editing;
    this.root.querySelector<HTMLElement>('[data-act=chart]')!.hidden = !!this.editing || symbol === this.opts.symbol();
    const del = this.root.querySelector<HTMLElement>('[data-act=delete]')!;
    const deleting = !!this.editing && this.confirming?.what === this.editing.id;
    del.hidden = !this.editing;
    const needed = !!this.editing && !!this.breaks(trades, others);
    del.toggleAttribute('disabled', needed);
    setText(del, needed ? 'Sold later, so it can’t go' : deleting ? 'Tap again to delete' : 'Delete trade');
    del.classList.toggle('danger', deleting);
    const remove = this.root.querySelector<HTMLElement>('[data-act=remove]')!;
    const count = this.visible().filter((t) => t.symbol === symbol).length;
    const move = this.root.querySelector<HTMLElement>('[data-act=move]')!;
    move.hidden = !!this.editing || count === 0 || portfolios.length === 1;
    setText(move, `Move ${ticker} to…`);
    const removing = this.confirming?.what === symbol;
    remove.hidden = !!this.editing || count === 0;
    setText(remove, removing ? 'Tap again to delete' : `Delete ${count === 1 ? 'the' : `all ${count}`} ${ticker} trade${count === 1 ? '' : 's'}`);
    remove.classList.toggle('danger', removing);
  }

  private note(symbol: string, portfolio: string, held: Holding | undefined, trade: { qty: number; price: number; time: number; fee?: number } | null, broken: Trade | null, available: number, id: string) {
    const holding = held ? `You hold ${qtyText(held.qty)} @ ${price(held.cost)}.` : 'Not in your portfolio yet.';
    const foreign = foreignQuote(symbol);
    if (foreign) {
      return `The portfolio counts in dollars, and this pair is priced in ${foreign}. Use its dollar pair.`;
    }
    if (this.date.value && this.enteredTime() === null) {
      return 'The date can’t be in the future.';
    }
    const qtyTyped = this.field('qty').value.trim();
    const priceText = this.field('price').value.trim();
    if (qtyTyped && !(parseDecimal(qtyTyped) > 0)) {
      return 'The quantity isn’t a number.';
    }
    if (priceText && !Number.isFinite(parseDecimal(priceText))) {
      return 'The price isn’t a number.';
    }
    const feeText = this.field('fee').value.trim();
    if (feeText && !Number.isFinite(parseDecimal(feeText))) {
      return 'The fee isn’t a number.';
    }
    const past = this.date.value !== dateInput(Date.now());
    if (!priceText && past && qtyTyped) {
      const close = this.defaultPrice(symbol);
      if (close === undefined) {
        return 'Looking up that day’s close… or type the price you paid.';
      }
    }
    if (!trade) {
      return holding;
    }
    if (broken?.id === id && this.side === 'sell') {
      return `You held ${qtyText(available)} then, so you can’t sell more than that.`;
    }
    if (broken) {
      return `That would leave your sale of ${qtyText(broken.qty)} on ${dayHeading(broken.time)} short of shares.`;
    }
    const others = this.opts.trades().filter((t) => t.id !== this.editing?.id);
    if (this.side === 'sell') {
      const gain = realisedOf(this.opts.shares([...others, { id: '', symbol, side: 'sell', ...trade, portfolio }])).get('') ?? 0;
      return `Proceeds ${money(trade.qty * trade.price - (trade.fee ?? 0))} · ${signedMoney(gain)} realised`;
    }
    const added: Trade = { id: 'new', symbol, side: 'buy', ...trade, portfolio };
    const after = this.held(symbol, this.within([...others, added], portfolio));
    const cost = `Cost ${money(trade.qty * trade.price + (trade.fee ?? 0))}`;
    return after ? `${cost} · then ${qtyText(after.qty)} @ ${price(after.cost)}` : cost;
  }

  // A sale already short stays editable, so a ledger can be put right.
  private breaks(before: Trade[], after: Trade[]) {
    const already = new Set(ledgerProblems(this.opts.shares(before)).map((t) => t.id));
    return ledgerProblems(this.opts.shares(after)).find((t) => !already.has(t.id)) ?? null;
  }

  private record() {
    const symbol = this.symbol;
    const trade = this.entered(symbol);
    if (!trade) {
      return;
    }
    const trades = this.opts.trades();
    const id = this.editing?.id ?? newTradeId();
    // Another device may have moved it since the form opened, so only a portfolio picked here is written.
    const moved = this.place !== (this.editing ? this.placeOf(this.editing) : FIRST);
    const portfolio = moved ? this.place : trades.find((t) => t.id === id)?.portfolio;
    this.opts.save(putTrade(trades, { id, symbol, side: this.side, ...trade, ...(portfolio === undefined ? {} : { portfolio }) }));
    this.edit(this.target);
  }

  private suggest() {
    clearTimeout(this.searchTimer);
    const query = this.field('symbol').value.trim();
    if (!query) {
      this.closeSuggestions(false);
      return;
    }
    this.searchTimer = window.setTimeout(() => {
      void this.opts
        .search(query)
        .then((found) => {
          if (this.field('symbol').value.trim() !== query) {
            return;
          }
          this.suggestions = found.slice(0, SUGGESTIONS);
          this.renderSuggestions();
        })
        .catch(() => {});
    }, 150);
  }

  private renderSuggestions() {
    const list = this.root.querySelector<HTMLUListElement>('.pf-suggest')!;
    list.innerHTML = this.suggestions
      .map(
        (s, i) =>
          `<li role="option" data-pick="${escapeHtml(s.id)}"${i === 0 ? ' aria-selected="true"' : ''}>` +
          `<strong>${escapeHtml(s.alias ?? s.ticker)}</strong><small>${escapeHtml(s.name ?? s.exchange)}</small></li>`,
      )
      .join('');
    list.hidden = this.suggestions.length === 0;
    this.field('symbol').setAttribute('aria-expanded', String(!list.hidden));
  }

  private closeSuggestions(restore: boolean) {
    const list = this.root.querySelector<HTMLUListElement>('.pf-suggest')!;
    list.hidden = true;
    this.field('symbol').setAttribute('aria-expanded', 'false');
    if (restore && document.activeElement !== this.field('symbol')) {
      this.field('symbol').value = tickerOf(this.symbol);
    }
  }

  private pick(symbol: string) {
    this.suggestions = [];
    this.closeSuggestions(false);
    this.target = symbol;
    this.editing = null;
    this.field('symbol').value = tickerOf(symbol);
    this.field('qty').focus();
    this.update();
  }

  private onSymbolKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (this.suggestions[0]) {
        this.pick(this.suggestions[0].id);
      }
    } else if (e.key === 'Escape') {
      this.field('symbol').value = tickerOf(this.symbol);
      this.closeSuggestions(false);
    }
  }

  private cancelConfirm() {
    if (this.confirming) {
      clearTimeout(this.confirming.timer);
      this.confirming = null;
      this.update();
    }
  }

  private ask(what: string) {
    this.cancelConfirm();
    this.confirming = { what, timer: window.setTimeout(() => this.cancelConfirm(), CONFIRM_MS) };
    this.update();
  }

  private onClick(e: Event) {
    const target = e.target as HTMLElement;
    const pick = target.closest<HTMLElement>('[data-pick]')?.dataset.pick;
    if (pick) {
      this.pick(pick);
      return;
    }
    const mode = target.closest<HTMLElement>('[data-mode]')?.dataset.mode as ChartMode | undefined;
    if (mode) {
      this.mode = mode;
      write(KEYS.portfolioChart, mode);
      this.update();
      return;
    }
    const picked = target.closest<HTMLElement>('[data-benchmark]')?.dataset.benchmark;
    if (picked) {
      this.benchmark = picked === this.benchmark?.symbol ? undefined : BENCHMARKS.find((b) => b.symbol === picked);
      write(KEYS.portfolioBenchmark, this.benchmark?.symbol ?? '');
      this.update();
      return;
    }
    const range = target.closest<HTMLElement>('[data-range]')?.dataset.range as Range | undefined;
    if (range) {
      this.range = range;
      write(KEYS.portfolioRange, range);
      this.update();
      return;
    }
    const side = target.closest<HTMLElement>('[data-side]')?.dataset.side as Trade['side'] | undefined;
    if (side) {
      this.side = side;
      this.renderForm();
      return;
    }
    const toggle = target.closest<HTMLElement>('[data-toggle]')?.dataset.toggle as SectionName | undefined;
    if (toggle) {
      this.setCollapsed(toggle, !this.collapsed[toggle]);
      return;
    }
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'delete' && this.editing) {
      if (this.confirming?.what !== this.editing.id) {
        this.ask(this.editing.id);
        return;
      }
      this.cancelConfirm();
      this.opts.save(removeTrade(this.opts.trades(), this.editing.id));
      this.edit(this.target);
      return;
    }
    if (act === 'remove' && this.confirming?.what !== this.symbol) {
      this.ask(this.symbol);
      return;
    }
    if (act === 'remove') {
      this.cancelConfirm();
      const gone = new Set(this.visible().filter((t) => t.symbol === this.symbol).map((t) => t.id));
      this.opts.save(this.opts.trades().filter((t) => !gone.has(t.id)));
      this.edit(this.target);
      return;
    }
    this.cancelConfirm();
    if (act === 'expand') {
      this.setFull(!this.full);
    } else if (act === 'gain-view') {
      const at = GAIN_VIEWS.findIndex((v) => v.key === this.gainView);
      this.gainView = GAIN_VIEWS[(at + 1) % GAIN_VIEWS.length].key;
      write(KEYS.gainView, this.gainView);
      this.update();
    } else if (act === 'sort') {
      this.openSort(target.closest<HTMLElement>('[data-act]')!);
    } else if (act === 'portfolios') {
      this.openPortfolios(target.closest<HTMLElement>('[data-act]')!);
    } else if (act === 'move') {
      this.openMove(target.closest<HTMLElement>('[data-act]')!);
    } else if (act === 'alert') {
      this.opts.onAlert();
    } else if (act === 'statement-csv') {
      this.downloadStatement();
    } else if (act === 'all-trades') {
      this.history = null;
      this.update();
    } else if (act === 'cancel') {
      this.edit(this.target);
    } else if (act === 'chart') {
      this.opts.onSelect(this.symbol);
    } else {
      const tradeRow = target.closest<HTMLElement>('[data-trade]')?.dataset.trade;
      const trade = tradeRow && this.opts.trades().find((t) => t.id === tradeRow);
      if (trade) {
        this.edit(trade.symbol, trade);
        this.showForm();
        return;
      }
      const symbol = target.closest<HTMLElement>('li[data-symbol]')?.dataset.symbol;
      if (!symbol) {
        return;
      }
      // Touch screens send no dblclick, so taps are timed here; the trades show once a second tap can no longer
      // come, as that moves the list.
      if (this.lastTap?.symbol === symbol) {
        clearTimeout(this.lastTap.timer);
        this.lastTap = null;
        this.opts.onSelect(symbol);
        return;
      }
      if (this.lastTap) {
        clearTimeout(this.lastTap.timer);
      }
      this.edit(symbol);
      const timer = window.setTimeout(() => {
        this.lastTap = null;
        this.showHistory(symbol);
      }, DOUBLE_TAP_MS);
      this.lastTap = { symbol, timer };
    }
  }
}
