import { REMOVE_ICON } from './icons';
import { newId } from '../chart/drawings';
import { formatPrice, pricePrecision } from '../chart/format';
import { indexInfo, indexNote, type IndexInfo } from '../data/indices';
import { usStockHoliday } from '../data/marketSessions';
import { isPerpetual, pairOf, parseSymbol } from '../data/symbols';
import type { FundamentalSummary } from '../../shared/fundamentals';
import type { DataFeed, MarketExtras, Ticker } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { loadFlags, loadNote, saveFlags, WATCHLIST_COLUMNS, type Flags, type WatchlistColumn, type WatchlistData } from '../store';
import type { MenuItem } from './contextMenu';
import { lazy } from './lazy';
import { formatUsd } from './screenerQuery';

export type Column = 'price' | WatchlistColumn;
export type SortKey = 'symbol' | Column;
export interface Sort {
  key: SortKey;
  dir: 1 | -1;
}

export const COLUMNS: Record<Column, [label: string, width: number, title: string]> = {
  price: ['Last', 74, 'Last price'],
  change: ['Chg', 56, 'Change'],
  changePct: ['Chg%', 56, 'Change %'],
  volume: ['Vol', 52, 'Volume today, or over 24 hours for crypto'],
  extended: ['Ext%', 54, 'Extended hours change %'],
  cap: ['Mkt cap', 56, 'Market cap at the last price, from SEC filings'],
  pe: ['P/E', 42, 'Price over trailing twelve months’ earnings per share'],
  yield: ['Div %', 44, 'Dividends of the last twelve months over the last price'],
};
const SIGNED = new Set<Column>(['change', 'changePct', 'extended']);
const FUNDAMENTAL = new Set<Column>(['cap', 'pe', 'yield']);
const SYMBOL_MIN = 48;
const SYMBOL_WITH_EXCHANGE = 78;
const COLUMN_GAP = 6;

export const SYMBOL_DRAG_TYPE = 'application/x-tickr-symbol';
const LIST_DRAG_TYPE = 'application/x-tickr-watchlist';

export interface WatchlistOptions {
  lists: WatchlistData[];
  activeId: string;
  onSelect(symbol: string): void;
  prefetch(symbol: string): void;
  onChange(lists: WatchlistData[], activeId: string): void;
  pickSymbol(onPick: (symbol: string) => void): void;
  prompt(title: string, initial?: string, action?: string): Promise<string | null>;
  undo(title: string, restore: () => void): void;
  alertOnList(list: WatchlistData): void;
  alertOnNews(list: WatchlistData): void;
  columns: string[];
  onColumns(columns: string[]): void;
  openCalendar(): void;
  openPerformance(list?: string): void;
  openNews(list?: string): void;
  loadFailed(error: unknown): void;
}

interface Row {
  el: HTMLLIElement;
  price: HTMLSpanElement;
  cells: HTMLSpanElement[];
  dot: HTMLElement;
  ticker?: Ticker;
}

interface Section {
  el: HTMLElement;
  title: HTMLElement;
  toggle: HTMLButtonElement;
  list: HTMLUListElement;
  rows: Map<string, Row>;
}

const EXCHANGE_CODES: Record<string, string> = { NASDAQ: 'NAS' };
const OFFICIAL: Record<IndexInfo['kind'], string> = {
  index: 'index',
  fund: 'fund price',
  commodity: 'benchmark price',
  forex: 'interbank rate',
  rate: 'Treasury yield',
  crypto: 'index',
  economy: 'figure',
};

const EXTENDED_LABELS: Record<NonNullable<Ticker['extended']>, string> = {
  pre: 'Pre-market',
  post: 'After-hours',
  overnight: 'Overnight',
};
export const FLAG_COLORS: [name: string, color: string][] = [
  ['Red', '#ef4f5f'],
  ['Orange', '#e8833a'],
  ['Yellow', '#e0b12a'],
  ['Green', '#26b67f'],
  ['Cyan', '#2fb3c9'],
  ['Blue', '#2f80ed'],
  ['Purple', '#a26bf2'],
];
export const FLAGGED = 'flagged';
const FLAG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 14V2.5M4 3h7.5l-1.8 3 1.8 3H4" /></svg>';
const FLASH_UP = 'rgba(8, 153, 129, 0.28)';
const FLASH_DOWN = 'rgba(242, 54, 69, 0.28)';

const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>';
const PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>';
const DOTS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r=".8" class="fill" /><circle cx="8" cy="8" r=".8" class="fill" /><circle cx="12.5" cy="8" r=".8" class="fill" /></svg>';

const SAVE_PRICES_MS = 5000;

function readSort(): Sort | null {
  const s = read<Partial<Sort>>(KEYS.watchlistSort);
  return s?.key && (s.dir === 1 || s.dir === -1) ? { key: s.key, dir: s.dir } : null;
}

function cellText(column: Column, v: number, price: number) {
  const sign = SIGNED.has(column) && v >= 0 ? '+' : '';
  if (column === 'change') {
    return sign + formatPrice(v, pricePrecision(price));
  }
  if (column === 'cap' || column === 'volume') {
    return formatUsd(v).slice(column === 'cap' ? 0 : 1);
  }
  return column === 'pe' ? v.toFixed(1) : `${sign}${v.toFixed(2)}%`;
}

export class Watchlist {
  lists: WatchlistData[];
  activeId: string;
  private readonly sections = new Map<string, Section>();
  private readonly tickers = new Map<string, Ticker>();
  private readonly saved = new Map<string, Ticker>(Object.entries(read<Record<string, Ticker>>(KEYS.watchlistPrices) ?? {}));
  private readonly pending = new Map<string, Ticker>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private current = '';
  sort: Sort | null = readSort();
  private frame = 0;
  private streamed = '';
  private unsubscribe = () => {};
  readonly container: HTMLElement;
  private readonly cols: HTMLElement;
  flags: Flags = loadFlags();
  lastFlag = 0;
  private flaggedCollapsed = false;
  private readonly root: HTMLElement;
  shown: Column[] = [];
  private readonly tools = lazy(() => import('./watchlistTools'), (e) => this.opts.loadFailed(e));
  private readonly summaries = new Map<string, FundamentalSummary>(Object.entries(read<Record<string, FundamentalSummary>>(KEYS.watchlistFundamentals) ?? {}));
  private summariesAsked = new Set<string>();

  constructor(
    root: HTMLElement,
    readonly feed: DataFeed & MarketExtras,
    readonly opts: WatchlistOptions,
  ) {
    this.lists = opts.lists.map((l) => ({ ...l, symbols: [...l.symbols] }));
    this.activeId = opts.activeId;
    this.container = root.querySelector('.wl-sections')!;
    this.cols = root.querySelector('.wl-cols')!;
    this.root = root;
    if (this.sort && !this.sortable.includes(this.sort.key)) {
      this.sort = null;
    }
    new ResizeObserver(() => this.fit()).observe(this.container);

    root.querySelector('[data-act=new-list]')!.addEventListener('click', () => void this.newList());
    root.querySelector('[data-act=lists-menu]')!.addEventListener('click', (e) => {
      const at = (e.currentTarget as HTMLElement).getBoundingClientRect();
      void this.tools.use((t) => t.showListsMenu(this, at));
    });
    this.cols.addEventListener('click', (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sort]')?.dataset.sort as SortKey | undefined;
      if (key) {
        this.nextSort(key);
      }
    });
    this.container.addEventListener('click', (e) => this.onClick(e));
    this.container.addEventListener('keydown', (e) => this.onKey(e));
    this.container.addEventListener('pointerover', (e) => {
      const symbol = (e.target as HTMLElement).closest<HTMLElement>('li[data-symbol]')?.dataset.symbol;
      if (symbol && e.pointerType !== 'touch') {
        this.opts.prefetch(symbol);
      }
    });
    this.container.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.container.addEventListener('dragstart', (e) => this.onDragStart(e));
    this.setColumns();
  }

  priceOf(symbol: string) {
    return (this.tickers.get(symbol) ?? this.saved.get(symbol))?.price;
  }

  setActive(symbol: string) {
    this.current = symbol;
    let shown = false;
    for (const section of this.sections.values()) {
      for (const [s, row] of section.rows) {
        row.el.classList.toggle('active', s === symbol);
      }
      const row = section.rows.get(symbol);
      if (row && !shown && !section.list.hidden) {
        row.el.scrollIntoView({ block: 'nearest' });
        shown = true;
      }
    }
  }

  menuFor(symbol: string): MenuItem {
    const holding = this.lists.filter((l) => l.symbols.includes(symbol));
    const label = holding.length
      ? `In ${holding[0].name}${holding.length > 1 ? ` and ${holding.length - 1} more` : ''}`
      : 'Add to watchlist';
    return {
      label,
      submenu: () => [
        ...this.lists.map((l) => {
          const has = l.symbols.includes(symbol);
          return { label: l.name, checked: has, action: () => (has ? this.removeSymbol(l, symbol) : this.addTo(l.id, symbol)) };
        }),
        'separator',
        { label: 'New list…', action: () => void this.newList(symbol) },
      ],
    };
  }

  flagMenu(symbol: string): MenuItem {
    const flag = this.flags[symbol];
    return {
      label: flag === undefined ? 'Flag' : `Flagged ${FLAG_COLORS[flag][0].toLowerCase()}`,
      submenu: () => [
        ...FLAG_COLORS.map(([name], k) => ({ label: name, checked: flag === k, action: () => this.setFlag(symbol, k) })),
        'separator',
        { label: 'Remove flag', disabled: flag === undefined, action: () => this.setFlag(symbol, null) },
      ],
    };
  }

  setFlag(symbol: string, color: number | null) {
    if (color === null) {
      delete this.flags[symbol];
    } else {
      this.flags = { ...this.flags, [symbol]: (this.lastFlag = color) };
    }
    saveFlags(this.flags);
    this.render();
  }

  private flagged(): WatchlistData | undefined {
    const symbols = Object.keys(this.flags).sort((a, b) => this.flags[a] - this.flags[b]);
    return symbols.length ? { id: FLAGGED, name: 'Flagged', symbols, collapsed: this.flaggedCollapsed } : undefined;
  }

  listOf(id: string | undefined) {
    return id === FLAGGED ? this.flagged() : this.lists.find((l) => l.id === id);
  }

  tableLists(held: string[]): WatchlistData[] {
    const flagged = this.flagged();
    return [...this.lists, ...(flagged ? [flagged] : []), ...(held.length ? [{ id: 'holdings', name: 'Holdings', symbols: held }] : [])];
  }

  use(listId: string) {
    if (listId === this.activeId || listId === FLAGGED) {
      return;
    }
    this.activeId = listId;
    for (const [id, section] of this.sections) {
      section.el.classList.toggle('current', id === listId);
    }
    this.save();
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const listId = target.closest<HTMLElement>('[data-list]')?.dataset.list;
    const list = this.listOf(listId);
    if (!list) {
      return;
    }
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    const li = target.closest<HTMLLIElement>('li[data-symbol]');
    this.use(list.id);
    if (act === 'flag' && li) {
      const symbol = li.dataset.symbol!;
      this.setFlag(symbol, this.flags[symbol] === undefined ? this.lastFlag : null);
    } else if (act === 'toggle') {
      this.setCollapsed(list, !list.collapsed);
    } else if (act === 'add') {
      this.opts.pickSymbol((s) => this.addTo(list.id, s));
    } else if (act === 'menu') {
      const at = target.closest<HTMLElement>('[data-act]')!.getBoundingClientRect();
      void this.tools.use((t) => t.showListMenu(this, list, at));
    } else if (act === 'remove' && li) {
      this.removeSymbol(list, li.dataset.symbol!);
    } else if (li) {
      this.sections.get(list.id)?.list.focus({ preventScroll: true });
      this.opts.onSelect(li.dataset.symbol!);
    }
  }

  private onKey(e: KeyboardEvent) {
    const list = this.listOf((e.target as HTMLElement).closest<HTMLElement>('[data-list]')?.dataset.list);
    if (!list || !(e.target as HTMLElement).matches('ul')) {
      return;
    }
    const order = this.order(list);
    const i = order.indexOf(this.current);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = order[Math.max(0, Math.min(order.length - 1, i + step))];
      if (next && next !== this.current) {
        this.opts.onSelect(next);
      }
      const after = order[order.indexOf(next) + step];
      if (after) {
        this.opts.prefetch(after);
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && i >= 0) {
      e.preventDefault();
      this.removeSymbol(list, this.current);
    }
  }

  private onContextMenu(e: MouseEvent) {
    const li = (e.target as HTMLElement).closest<HTMLLIElement>('li[data-symbol]');
    const list = this.listOf(li?.closest<HTMLElement>('[data-list]')?.dataset.list);
    if (!li || !list) {
      return;
    }
    e.preventDefault();
    void this.tools.use((t) => t.showRowMenu(this, list, li.dataset.symbol!, e.clientX, e.clientY));
  }

  private onDragStart(e: DragEvent) {
    const head = (e.target as HTMLElement).closest<HTMLElement>('.wl-sec-head');
    if (head && e.dataTransfer) {
      if (head.closest<HTMLElement>('[data-list]')!.dataset.list === FLAGGED) {
        return e.preventDefault();
      }
      const list = head.closest<HTMLElement>('[data-list]')!.dataset.list!;
      e.dataTransfer.setData(LIST_DRAG_TYPE, list);
      e.dataTransfer.effectAllowed = 'move';
      void this.tools.use((t) => t.followDrag(this, { list }));
      return;
    }
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-symbol]');
    const from = li?.closest<HTMLElement>('[data-list]')?.dataset.list;
    if (!li || !from || !e.dataTransfer) {
      return;
    }
    const symbol = li.dataset.symbol!;
    e.dataTransfer.setData(SYMBOL_DRAG_TYPE, symbol);
    e.dataTransfer.setData('text/plain', parseSymbol(symbol).ticker);
    e.dataTransfer.effectAllowed = 'copyMove';
    void this.tools.use((t) => t.followDrag(this, { symbol, from }));
  }

  addTo(listId: string, symbol: string) {
    if (listId === FLAGGED) {
      return this.setFlag(symbol, this.lastFlag);
    }
    const list = this.listOf(listId);
    if (!list || list.symbols.includes(symbol)) {
      return;
    }
    list.symbols.push(symbol);
    list.collapsed = false;
    this.changed();
  }

  removeSymbol(list: WatchlistData, symbol: string) {
    if (list.id === FLAGGED) {
      const color = this.flags[symbol];
      if (color === undefined) {
        return;
      }
      this.setFlag(symbol, null);
      this.opts.undo(`Removed the flag from ${parseSymbol(symbol).ticker}`, () => this.setFlag(symbol, color));
      return;
    }
    const at = list.symbols.indexOf(symbol);
    if (at < 0) {
      return;
    }
    list.symbols = list.symbols.filter((s) => s !== symbol);
    this.changed();
    this.opts.undo(`Removed ${parseSymbol(symbol).ticker} from ${list.name}`, () => {
      if (!this.lists.includes(list) || list.symbols.includes(symbol)) {
        return;
      }
      list.symbols.splice(Math.min(at, list.symbols.length), 0, symbol);
      this.changed();
    });
  }

  private setCollapsed(list: WatchlistData, collapsed: boolean) {
    if (list.id === FLAGGED) {
      this.flaggedCollapsed = collapsed;
      return this.render();
    }
    list.collapsed = collapsed;
    this.changed();
  }

  async newList(symbol?: string, from: WatchlistData | null = null) {
    const name = await this.opts.prompt(symbol ? `New watchlist with ${parseSymbol(symbol).ticker}` : 'New watchlist', '', 'Create');
    if (!name) {
      return;
    }
    if (symbol && from) {
      from.symbols = from.symbols.filter((s) => s !== symbol);
    }
    const list: WatchlistData = { id: newId(), name, symbols: symbol ? [symbol] : [] };
    this.lists.push(list);
    this.activeId = list.id;
    this.changed();
    this.sections.get(list.id)?.el.scrollIntoView({ block: 'nearest' });
  }

  private nextSort(key: SortKey) {
    const first = key === 'symbol' ? 1 : -1;
    this.setSort(this.sort?.key !== key ? { key, dir: first } : this.sort.dir === first ? { key, dir: first === 1 ? -1 : 1 } : null);
  }

  setSort(sort: Sort | null) {
    this.sort = sort;
    write(KEYS.watchlistSort, sort);
    this.renderHeader();
    this.reorder();
  }

  private renderHeader() {
    this.cols.innerHTML =
      (['symbol', ...this.shown] as SortKey[])
        .map((key) => {
          const [label, , title] = key === 'symbol' ? ['Symbol', 0, 'Symbol'] : COLUMNS[key];
          const dir = this.sort?.key === key ? this.sort.dir : 0;
          return (
            `<button data-sort="${key}" title="${title}. Click to sort; a third click brings back your own order." ` +
            `data-dir="${dir ? (dir > 0 ? 'asc' : 'desc') : ''}" aria-sort="${dir ? (dir > 0 ? 'ascending' : 'descending') : 'none'}">${label}</button>`
          );
        })
        .join('') + '<span aria-hidden="true"></span>';
  }

  get chosen(): Column[] {
    return ['price', ...WATCHLIST_COLUMNS.filter((c) => this.opts.columns.includes(c))];
  }

  get sortable(): SortKey[] {
    return ['symbol', ...this.chosen];
  }

  chooseColumns(columns: string[]) {
    this.opts.columns = columns;
    this.opts.onColumns(columns);
    if (this.sort && !this.sortable.includes(this.sort.key)) {
      this.setSort(null);
    }
    this.setColumns();
    void this.loadSummaries();
  }

  private fitting(): Column[] {
    const width = this.container.clientWidth || this.root.clientWidth;
    const out = this.chosen;
    if (!width) {
      return out;
    }
    const end = parseFloat(getComputedStyle(this.root).getPropertyValue('--wl-end'));
    const symbol = () => (out.includes('change') ? SYMBOL_WITH_EXCHANGE : SYMBOL_MIN);
    const needed = () => out.reduce((sum, c) => sum + COLUMNS[c][1] + COLUMN_GAP, 20 + symbol() + COLUMN_GAP + end);
    while (out.length > 2 && needed() > width) {
      const change = out.indexOf('change');
      out.splice(change < 0 ? -1 : change, 1);
    }
    return out;
  }

  private fit() {
    if (this.container.clientWidth && this.fitting().join() !== this.shown.join()) {
      this.setColumns();
    }
  }

  private setColumns() {
    this.shown = this.fitting();
    this.root.style.setProperty('--wl-columns', this.shown.map((c) => `${COLUMNS[c][1]}px`).join(' '));
    this.renderHeader();
    this.sections.clear();
    this.render();
  }

  private value(column: Column, t: Ticker): number {
    if (column === 'volume') {
      return t.volume ?? NaN;
    }
    if (column === 'extended') {
      return !t.extended ? NaN : t.extended !== 'pre' && t.regularClose ? (t.price / t.regularClose - 1) * 100 : t.changePct;
    }
    if (column === 'price' || column === 'change' || column === 'changePct') {
      return t[column];
    }
    const s = this.summaries.get(t.symbol);
    if (column === 'cap') {
      return s?.shares ? t.price * s.shares : NaN;
    }
    if (column === 'pe') {
      return s?.eps && s.eps > 0 ? t.price / s.eps : NaN;
    }
    return s?.dividendPerShare ? (s.dividendPerShare / t.price) * 100 : NaN;
  }

  private order(list: WatchlistData): string[] {
    const symbols = [...list.symbols];
    if (!this.sort) {
      return symbols;
    }
    const { key, dir } = this.sort;
    if (key === 'symbol') {
      return symbols.sort((a, b) => dir * parseSymbol(a).ticker.localeCompare(parseSymbol(b).ticker));
    }
    const values = new Map<string, number>();
    for (const s of symbols) {
      const t = this.tickers.get(s) ?? this.saved.get(s);
      values.set(s, t ? this.value(key, t) : NaN);
    }
    return symbols.sort((a, b) => {
      const [va, vb] = [values.get(a)!, values.get(b)!];
      const missing = +Number.isNaN(va) - +Number.isNaN(vb);
      return missing || (Number.isNaN(va) ? 0 : dir * (va - vb));
    });
  }

  private reorder() {
    for (const [id, section] of this.sections) {
      const list = this.listOf(id);
      if (!list || list.collapsed) {
        continue;
      }
      this.order(list).forEach((s, i) => {
        const el = section.rows.get(s)?.el;
        const there = section.list.children[i];
        if (el && el !== there) {
          section.list.insertBefore(el, there ?? null);
        }
      });
    }
  }

  save() {
    this.opts.onChange(
      this.lists.map((l) => ({ ...l, symbols: [...l.symbols] })),
      this.activeId,
    );
  }

  changed() {
    this.save();
    this.render();
  }

  private section(list: WatchlistData): Section {
    const existing = this.sections.get(list.id);
    if (existing) {
      return existing;
    }
    const el = document.createElement('section');
    el.className = 'wl-section';
    el.dataset.list = list.id;
    el.innerHTML =
      `<header class="wl-sec-head" draggable="true"><button class="wl-toggle" data-act="toggle">${CHEVRON}<span></span></button>` +
      `<button class="icon-btn" data-act="add">${PLUS}</button><button class="icon-btn" data-act="menu" aria-haspopup="menu">${DOTS}</button></header>` +
      '<ul class="wl-list" tabindex="0"></ul>';
    const section: Section = {
      el,
      title: el.querySelector('.wl-toggle span')!,
      toggle: el.querySelector('.wl-toggle')!,
      list: el.querySelector('ul')!,
      rows: new Map(),
    };
    this.sections.set(list.id, section);
    return section;
  }

  private row(section: Section, symbol: string): Row {
    const existing = section.rows.get(symbol);
    if (existing) {
      return existing;
    }
    const el = document.createElement('li');
    el.draggable = true;
    el.dataset.symbol = symbol;
    el.innerHTML =
      `<button class="flag" data-act="flag">${FLAG}</button>` +
      `<span class="sym"></span>${this.shown.map((c) => `<span class="${c === 'price' ? 'price">—' : 'cell">'}</span>`).join('')}` +
      `<button class="remove" data-act="remove">${REMOVE_ICON}</button>`;
    const { ticker, exchange, market } = parseSymbol(symbol);
    el.querySelector('.sym')!.innerHTML = '<span class="ticker"></span><i class="ext-dot" hidden></i>';
    const index = indexInfo(symbol);
    const perp = market === 'crypto' && isPerpetual(ticker);
    el.querySelector('.sym .ticker')!.textContent = index?.alias ?? (perp ? pairOf(ticker) : ticker);
    if (index) {
      el.title = index.perp || index.etf
        ? `${index.name} · ${indexNote(index).toLowerCase()}, not the official ${OFFICIAL[index.kind]}`
        : `${index.name}: official ${index.monthly ? 'monthly' : 'daily'} data from FRED (Federal Reserve Bank of St. Louis)`;
    }
    if (perp) {
      el.querySelector('.sym')!.append(Object.assign(document.createElement('span'), { className: 'perp', textContent: '.P' }));
      el.title = `${pairOf(ticker)} perpetual futures`;
    }
    if (market === 'us') {
      const badge = Object.assign(document.createElement('span'), { className: 'badge', title: exchange });
      badge.textContent = EXCHANGE_CODES[exchange] ?? exchange;
      el.querySelector('.sym')!.append(badge);
    }
    const remove = el.querySelector<HTMLButtonElement>('.remove')!;
    remove.title = 'Remove';
    remove.setAttribute('aria-label', `Remove ${ticker}`);
    const row: Row = {
      el,
      price: el.querySelector('.price')!,
      cells: [...el.querySelectorAll<HTMLSpanElement>('.cell')],
      dot: el.querySelector('.ext-dot')!,
    };
    section.rows.set(symbol, row);
    this.paintDot(row, symbol);
    const known = this.tickers.get(symbol);
    const saved = known ? undefined : this.saved.get(symbol);
    if (known || saved) {
      this.paint(row, (known ?? saved)!, false);
    }
    el.classList.toggle('stale', !!saved);
    return row;
  }

  render() {
    for (const [id] of this.sections) {
      if (!this.listOf(id)) {
        this.sections.delete(id);
      }
    }
    const flagged = this.flagged();
    const sections = [...(flagged ? [flagged] : []), ...this.lists].map((list) => {
      const section = this.section(list);
      const keep = new Set(list.symbols);
      for (const s of [...section.rows.keys()]) {
        if (!keep.has(s)) {
          section.rows.delete(s);
        }
      }
      section.title.textContent = `${list.name} (${list.symbols.length})`;
      section.toggle.setAttribute('aria-expanded', String(!list.collapsed));
      section.toggle.title = `${list.collapsed ? 'Expand' : 'Collapse'} ${list.name}. Drag to reorder lists.`;
      section.el.classList.toggle('collapsed', !!list.collapsed);
      section.el.classList.toggle('current', list.id === this.activeId);
      section.el.querySelector('[data-act=add]')!.setAttribute('title', `Add symbol to ${list.name}`);
      section.el.querySelector('[data-act=menu]')!.setAttribute('title', `${list.name} actions`);
      section.list.setAttribute('aria-label', list.name);
      section.list.hidden = !!list.collapsed;
      section.list.replaceChildren(...this.order(list).map((s) => this.row(section, s).el));
      section.list.classList.toggle('empty', list.symbols.length === 0);
      for (const [symbol, row] of section.rows) {
        this.paintFlag(row, symbol);
      }
      return section.el;
    });
    this.container.replaceChildren(...sections);
    this.setActive(this.current);
    this.subscribe();
  }

  private paintFlag(row: Row, symbol: string) {
    const note = loadNote(symbol);
    const name = row.el.querySelector<HTMLElement>('.ticker')!;
    name.classList.toggle('noted', !!note);
    name.title = note;
    const flag = this.flags[symbol];
    const button = row.el.querySelector<HTMLElement>('.flag')!;
    row.el.classList.toggle('flagged', flag !== undefined);
    row.el.style.setProperty('--flag', flag === undefined ? '' : FLAG_COLORS[flag][1]);
    const ticker = parseSymbol(symbol).ticker;
    button.title = flag === undefined ? `Flag ${ticker} ${FLAG_COLORS[this.lastFlag][0].toLowerCase()}` : `Flagged ${FLAG_COLORS[flag][0].toLowerCase()}. Click to remove.`;
    button.setAttribute('aria-label', button.title);
  }

  private subscribe() {
    const shown = [...this.lists, this.flagged()].filter((l): l is WatchlistData => !!l && !l.collapsed);
    const symbols = [...new Set(shown.flatMap((l) => l.symbols))];
    const key = symbols.join(',');
    if (key === this.streamed) {
      return;
    }
    this.streamed = key;
    void this.loadSummaries();
    this.unsubscribe();
    this.unsubscribe = this.feed.subscribeTickers(symbols, (t) => {
      this.pending.set(t.symbol, t);
      this.frame ||= requestAnimationFrame(() => this.flush());
    });
  }

  private flush() {
    this.frame = 0;
    for (const t of this.pending.values()) {
      this.tickers.set(t.symbol, t);
      for (const section of this.sections.values()) {
        const row = section.rows.get(t.symbol);
        if (row) {
          this.paint(row, t, true);
        }
      }
    }
    this.pending.clear();
    if (this.sort && this.sort.key !== 'symbol') {
      this.reorder();
    }
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = undefined;
      const listed = new Set(this.lists.flatMap((l) => l.symbols));
      const prices = [...this.saved, ...this.tickers].filter(([symbol]) => listed.has(symbol));
      write(KEYS.watchlistPrices, Object.fromEntries(prices));
    }, SAVE_PRICES_MS);
  }

  private async loadSummaries() {
    if (!this.chosen.some((c) => FUNDAMENTAL.has(c)) || !this.feed.fetchFundamentalSummaries) {
      return;
    }
    const wanted = [...new Set(this.lists.flatMap((l) => l.symbols))].filter((s) => parseSymbol(s).market === 'us' && !this.summariesAsked.has(s));
    if (wanted.length === 0) {
      return;
    }
    wanted.forEach((s) => this.summariesAsked.add(s));
    const got = await this.feed.fetchFundamentalSummaries(wanted).catch(() => null);
    if (!got) {
      wanted.forEach((s) => this.summariesAsked.delete(s));
      return;
    }
    for (const [symbol, s] of Object.entries(got)) {
      this.summaries.set(symbol, s);
    }
    const listed = new Set(this.lists.flatMap((l) => l.symbols));
    write(KEYS.watchlistFundamentals, Object.fromEntries([...this.summaries].filter(([symbol]) => listed.has(symbol))));
    for (const section of this.sections.values()) {
      for (const [symbol, row] of section.rows) {
        const t = row.ticker ?? this.saved.get(symbol);
        if (t) {
          this.paintCells(row, t);
        }
      }
    }
    if (this.sort && FUNDAMENTAL.has(this.sort.key as Column)) {
      this.reorder();
    }
  }

  private paintCells(row: Row, t: Ticker) {
    row.cells.forEach((cell, i) => {
      const column = this.shown[i + 1];
      const v = this.value(column, t);
      const text = Number.isNaN(v) ? '—' : cellText(column, v, t.price);
      if (cell.textContent !== text) {
        cell.textContent = text;
      }
      if (SIGNED.has(column)) {
        cell.className = `cell ${Number.isNaN(v) ? '' : v >= 0 ? 'up' : 'down'}`;
      }
    });
  }

  renderHoliday() {
    for (const section of this.sections.values()) {
      for (const [symbol, row] of section.rows) {
        this.paintDot(row, symbol);
      }
    }
  }

  private paintDot(row: Row, symbol: string) {
    const t = row.ticker;
    const holiday = !t?.extended && parseSymbol(symbol).market === 'us' && usStockHoliday(Date.now());
    row.dot.hidden = !t?.extended && !holiday;
    row.price.removeAttribute('title');
    if (t?.extended) {
      row.dot.className = `ext-dot ${t.extended}`;
      row.price.title = row.dot.title = `${EXTENDED_LABELS[t.extended]} price${t.delayed ? ', 15 minutes delayed' : ''}`;
    } else if (holiday) {
      row.dot.className = 'ext-dot holiday';
      row.dot.title = 'US market closed for a holiday';
    }
  }

  private paint(row: Row, t: Ticker, flash: boolean) {
    const before = row.ticker?.price;
    row.ticker = t;
    row.el.classList.remove('stale');
    row.price.textContent = formatPrice(t.price, pricePrecision(t.price));
    this.paintDot(row, t.symbol);
    this.paintCells(row, t);
    if (flash && before !== undefined && before !== t.price) {
      row.price.animate([{ backgroundColor: t.price > before ? FLASH_UP : FLASH_DOWN }, { backgroundColor: 'transparent' }], {
        duration: 700,
        easing: 'ease-out',
      });
    }
  }
}
