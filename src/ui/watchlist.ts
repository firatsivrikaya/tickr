import { newId } from '../chart/drawings';
import { formatPrice, pricePrecision } from '../chart/format';
import { indexInfo, indexNote, type IndexInfo } from '../data/indices';
import { usStockHoliday } from '../data/marketSessions';
import { isPerpetual, pairOf, parseSymbol } from '../data/symbols';
import type { FundamentalSummary } from '../../shared/fundamentals';
import type { DataFeed, MarketExtras, Ticker } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { loadFlags, saveFlags, type Flags, type WatchlistData } from '../store';
import { copyText, showContextMenu, type MenuItem } from './contextMenu';
import { formatUsd } from './screenerQuery';

type SortKey = 'symbol' | 'price' | 'change' | 'changePct';

export const SYMBOL_DRAG_TYPE = 'application/x-tickr-symbol';
const LIST_DRAG_TYPE = 'application/x-tickr-watchlist';

export interface WatchlistOptions {
  lists: WatchlistData[];
  activeId: string;
  onSelect(symbol: string): void;
  // A row the pointer rests on, or the next ones when stepping through with the keyboard, is likely to be opened.
  prefetch(symbol: string): void;
  onChange(lists: WatchlistData[], activeId: string): void;
  pickSymbol(onPick: (symbol: string) => void): void;
  prompt(title: string, initial?: string): Promise<string | null>;
  undo(title: string, restore: () => void): void;
  alertOnList(list: WatchlistData): void;
  fundamentals: boolean;
  onFundamentals(on: boolean): void;
}

interface Row {
  el: HTMLLIElement;
  price: HTMLSpanElement;
  change: HTMLSpanElement;
  pct: HTMLSpanElement;
  dot: HTMLElement;
  cap: HTMLSpanElement;
  pe: HTMLSpanElement;
  yld: HTMLSpanElement;
  ticker?: Ticker;
}

interface Section {
  el: HTMLElement;
  title: HTMLElement;
  toggle: HTMLButtonElement;
  list: HTMLUListElement;
  rows: Map<string, Row>;
}

interface DropTarget {
  listId: string;
  el: HTMLElement;
  before?: { symbol: string; after: boolean };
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
// The section that gathers every flagged symbol; it isn't a list of its own, so nothing is saved under it.
const FLAGGED = 'flagged';
const FLAG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 14V2.5M4 3h7.5l-1.8 3 1.8 3H4" /></svg>';
const FLASH_UP = 'rgba(8, 153, 129, 0.28)';
const FLASH_DOWN = 'rgba(242, 54, 69, 0.28)';

const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>';
const PLUS = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>';
const DOTS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r=".8" class="fill" /><circle cx="8" cy="8" r=".8" class="fill" /><circle cx="12.5" cy="8" r=".8" class="fill" /></svg>';

const SAVE_PRICES_MS = 5000;

export class Watchlist {
  private lists: WatchlistData[];
  private activeId: string;
  private readonly sections = new Map<string, Section>();
  private readonly tickers = new Map<string, Ticker>();
  private readonly saved = new Map<string, Ticker>(Object.entries(read<Record<string, Ticker>>(KEYS.watchlistPrices) ?? {}));
  private readonly pending = new Map<string, Ticker>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private current = '';
  private sort: { key: SortKey; dir: 1 | -1 } | null = null;
  private dragging: { symbol: string; from: string } | null = null;
  private draggingList: string | null = null;
  private frame = 0;
  private streamed = '';
  private unsubscribe = () => {};
  private readonly container: HTMLElement;
  private readonly cols: HTMLElement;
  private flags: Flags = loadFlags();
  private lastFlag = 0;
  private flaggedCollapsed = false;
  private readonly root: HTMLElement;
  private showFundamentals: boolean;
  private readonly summaries = new Map<string, FundamentalSummary>(Object.entries(read<Record<string, FundamentalSummary>>(KEYS.watchlistFundamentals) ?? {}));
  private summariesAsked = new Set<string>();

  constructor(
    root: HTMLElement,
    private readonly feed: DataFeed & MarketExtras,
    private readonly opts: WatchlistOptions,
  ) {
    this.lists = opts.lists.map((l) => ({ ...l, symbols: [...l.symbols] }));
    this.activeId = opts.activeId;
    this.container = root.querySelector('.wl-sections')!;
    this.cols = root.querySelector('.wl-cols')!;
    this.root = root;
    this.showFundamentals = opts.fundamentals;
    root.classList.toggle('wl-fund', this.showFundamentals);

    root.querySelector('[data-act=new-list]')!.addEventListener('click', () => void this.newList());
    this.cols.addEventListener('click', (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sort]')?.dataset.sort as SortKey | undefined;
      if (key) {
        this.toggleSort(key);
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
    this.container.addEventListener('dragover', (e) => this.onDragOver(e));
    this.container.addEventListener('dragleave', (e) => {
      if (!this.container.contains(e.relatedTarget as Node | null)) {
        this.markDrop(null);
      }
    });
    this.container.addEventListener('drop', (e) => this.onDrop(e));
    this.container.addEventListener('dragend', () => {
      this.dragging = null;
      this.draggingList = null;
      this.markDrop(null);
    });
    this.render();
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

  private listOf(id: string | undefined) {
    return id === FLAGGED ? this.flagged() : this.lists.find((l) => l.id === id);
  }

  private use(listId: string) {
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
      this.listMenu(list, target.closest<HTMLElement>('[data-act]')!);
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
    const symbol = li.dataset.symbol!;
    const flagged = list.id === FLAGGED;
    const others = this.lists.filter((l) => l.id !== list.id);
    const transfer = (copy: boolean): MenuItem => ({
      label: copy ? 'Copy to' : 'Move to',
      submenu: () => [
        ...others.map((l) => ({
          label: l.name,
          disabled: l.symbols.includes(symbol),
          action: () => this.transfer(symbol, list.id, l.id, copy),
        })),
        ...(others.length ? ['separator' as const] : []),
        { label: 'New list…', action: () => void this.newList(symbol, copy ? null : list) },
      ],
    });
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Open chart', action: () => this.opts.onSelect(symbol) },
      { label: 'Copy symbol', action: () => copyText(parseSymbol(symbol).ticker) },
      this.flagMenu(symbol),
      'separator',
      ...(flagged ? [] : [transfer(false)]),
      transfer(true),
      'separator',
      {
        label: flagged ? 'Remove flag' : `Remove from ${list.name}`,
        hint: 'Del',
        danger: !flagged,
        action: () => this.removeSymbol(list, symbol),
      },
    ]);
  }

  private listMenu(list: WatchlistData, anchor: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    if (list.id === FLAGGED) {
      showContextMenu(r.left, r.bottom + 4, [
        { label: 'Flag a symbol…', action: () => this.opts.pickSymbol((s) => this.setFlag(s, this.lastFlag)) },
        { label: 'Remove all flags', danger: true, action: () => this.clearFlags() },
      ]);
      return;
    }
    const at = this.lists.indexOf(list);
    showContextMenu(r.left, r.bottom + 4, [
      { label: 'Add symbol…', action: () => this.opts.pickSymbol((s) => this.addTo(list.id, s)) },
      { label: 'Alert on this list…', disabled: list.symbols.length === 0, action: () => this.opts.alertOnList(list) },
      { label: 'Rename…', action: () => void this.renameList(list) },
      { label: 'Move up', disabled: at === 0, action: () => this.moveList(list, -1) },
      { label: 'Move down', disabled: at === this.lists.length - 1, action: () => this.moveList(list, 1) },
      'separator',
      { label: 'Market cap, P/E and yield', checked: this.showFundamentals, action: () => this.setFundamentals(!this.showFundamentals) },
      { label: 'New list…', action: () => void this.newList() },
      { label: `Delete ${list.name}`, danger: true, disabled: this.lists.length === 1, action: () => this.deleteList(list) },
    ]);
  }

  private onDragStart(e: DragEvent) {
    const head = (e.target as HTMLElement).closest<HTMLElement>('.wl-sec-head');
    if (head && e.dataTransfer) {
      if (head.closest<HTMLElement>('[data-list]')!.dataset.list === FLAGGED) {
        return e.preventDefault();
      }
      this.draggingList = head.closest<HTMLElement>('[data-list]')!.dataset.list!;
      e.dataTransfer.setData(LIST_DRAG_TYPE, this.draggingList);
      e.dataTransfer.effectAllowed = 'move';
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
    this.dragging = { symbol, from };
  }

  private onDragOver(e: DragEvent) {
    if (this.draggingList) {
      const target = this.listDropTarget(e);
      this.markDrop(target && { listId: target.id, el: target.el, before: { symbol: '', after: target.after } });
      if (target) {
        e.preventDefault();
      }
      return;
    }
    const target = this.dropTarget(e);
    this.markDrop(target);
    if (!target || !e.dataTransfer) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = this.copying(e, target) ? 'copy' : 'move';
  }

  private onDrop(e: DragEvent) {
    if (this.draggingList) {
      const target = this.listDropTarget(e);
      this.markDrop(null);
      if (!target) {
        return;
      }
      e.preventDefault();
      this.placeList(this.draggingList, target.id, target.after);
      return;
    }
    const target = this.dropTarget(e);
    this.markDrop(null);
    if (!target || !this.dragging) {
      return;
    }
    e.preventDefault();
    this.transfer(this.dragging.symbol, this.dragging.from, target.listId, this.copying(e, target), target.before);
  }

  private listDropTarget(e: DragEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-list]');
    const id = el?.dataset.list;
    if (!el || !id) {
      return null;
    }
    const box = el.getBoundingClientRect();
    const after = e.clientY > box.top + Math.min(box.height, 60) / 2;
    return id === this.draggingList ? null : { id, el, after };
  }

  private placeList(id: string, targetId: string, after: boolean) {
    const list = this.listOf(id);
    if (!list || id === targetId) {
      return;
    }
    const rest = this.lists.filter((l) => l !== list);
    const at = rest.findIndex((l) => l.id === targetId);
    if (at < 0) {
      return;
    }
    rest.splice(at + (after ? 1 : 0), 0, list);
    this.lists = rest;
    this.changed();
  }

  private copying(e: DragEvent, target: DropTarget) {
    return target.listId !== this.dragging?.from && (e.ctrlKey || e.altKey || e.metaKey);
  }

  // A row takes the symbol at its position; a section header or empty space appends to that list. Positions only
  // apply while the lists aren't sorted by a column.
  private dropTarget(e: DragEvent): DropTarget | null {
    if (!this.dragging) {
      return null;
    }
    const el = e.target as HTMLElement;
    const section = el.closest<HTMLElement>('[data-list]');
    const listId = section?.dataset.list;
    if (!section || !listId) {
      return null;
    }
    const li = el.closest<HTMLElement>('li[data-symbol]');
    if (li && !this.sort) {
      const box = li.getBoundingClientRect();
      return { listId, el: li, before: { symbol: li.dataset.symbol!, after: e.clientY > box.top + box.height / 2 } };
    }
    if (listId === this.dragging.from) {
      return null;
    }
    return { listId, el: section };
  }

  private markDrop(target: DropTarget | null) {
    for (const el of this.container.querySelectorAll('.drop-before, .drop-after, .drop-into')) {
      el.classList.remove('drop-before', 'drop-after', 'drop-into');
    }
    if (!target) {
      return;
    }
    target.el.classList.add(target.before ? (target.before.after ? 'drop-after' : 'drop-before') : 'drop-into');
  }

  private transfer(symbol: string, fromId: string, toId: string, copy: boolean, before?: DropTarget['before']) {
    if (toId === FLAGGED) {
      return this.setFlag(symbol, this.flags[symbol] ?? this.lastFlag);
    }
    if (fromId === FLAGGED) {
      copy = true;
    }
    const from = this.listOf(fromId);
    const to = this.listOf(toId);
    if (!from || !to || before?.symbol === symbol) {
      return;
    }
    if (fromId !== toId && !copy) {
      from.symbols = from.symbols.filter((s) => s !== symbol);
    }
    const symbols = to.symbols.filter((s) => s !== symbol);
    const at = before ? symbols.indexOf(before.symbol) + (before.after ? 1 : 0) : symbols.length;
    symbols.splice(at < 0 ? symbols.length : at, 0, symbol);
    to.symbols = symbols;
    if (to.collapsed && fromId !== toId) {
      to.collapsed = false;
    }
    this.use(to.id);
    this.changed();
  }

  private addTo(listId: string, symbol: string) {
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

  private removeSymbol(list: WatchlistData, symbol: string) {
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

  private moveList(list: WatchlistData, dir: -1 | 1) {
    const at = this.lists.indexOf(list);
    const to = at + dir;
    if (to < 0 || to >= this.lists.length) {
      return;
    }
    [this.lists[at], this.lists[to]] = [this.lists[to], this.lists[at]];
    this.changed();
  }

  // `symbol` starts the new list; with `from`, it moves out of that list.
  private async newList(symbol?: string, from: WatchlistData | null = null) {
    const name = await this.opts.prompt(symbol ? `New watchlist with ${parseSymbol(symbol).ticker}` : 'New watchlist', '');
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

  private async renameList(list: WatchlistData) {
    const name = await this.opts.prompt('Rename watchlist', list.name);
    if (!name) {
      return;
    }
    list.name = name;
    this.changed();
  }

  private deleteList(list: WatchlistData) {
    if (this.lists.length === 1) {
      return;
    }
    const at = this.lists.indexOf(list);
    this.lists = this.lists.filter((l) => l !== list);
    if (this.activeId === list.id) {
      this.activeId = this.lists[Math.min(at, this.lists.length - 1)].id;
    }
    this.changed();
    this.opts.undo(`Deleted watchlist ${list.name}`, () => {
      if (this.lists.includes(list)) {
        return;
      }
      this.lists.splice(Math.min(at, this.lists.length), 0, list);
      this.changed();
    });
  }

  private toggleSort(key: SortKey) {
    if (this.sort?.key !== key) {
      this.sort = { key, dir: key === 'symbol' ? 1 : -1 };
    } else if (this.sort.dir === (key === 'symbol' ? 1 : -1)) {
      this.sort = { key, dir: key === 'symbol' ? -1 : 1 };
    } else {
      this.sort = null;
    }
    const sort = this.sort;
    for (const b of this.cols.querySelectorAll<HTMLElement>('[data-sort]')) {
      const on = sort && sort.key === b.dataset.sort;
      b.dataset.dir = on ? (sort.dir === 1 ? 'asc' : 'desc') : '';
      b.setAttribute('aria-sort', on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
    }
    this.reorder();
  }

  private order(list: WatchlistData): string[] {
    const symbols = [...list.symbols];
    if (!this.sort) {
      return symbols;
    }
    const { key, dir } = this.sort;
    const value = (s: string) => (key === 'symbol' ? parseSymbol(s).ticker : ((this.tickers.get(s) ?? this.saved.get(s))?.[key] ?? NaN));
    return symbols.sort((a, b) => {
      const [va, vb] = [value(a), value(b)];
      if (typeof va === 'string' || typeof vb === 'string') {
        return dir * String(va).localeCompare(String(vb));
      }
      if (Number.isNaN(va)) {
        return 1;
      }
      if (Number.isNaN(vb)) {
        return -1;
      }
      return dir * (va - vb);
    });
  }

  private reorder() {
    for (const list of this.lists) {
      const section = this.sections.get(list.id);
      if (!section) {
        continue;
      }
      for (const s of this.order(list)) {
        const row = section.rows.get(s);
        if (row) {
          section.list.appendChild(row.el);
        }
      }
    }
  }

  private save() {
    this.opts.onChange(
      this.lists.map((l) => ({ ...l, symbols: [...l.symbols] })),
      this.activeId,
    );
  }

  private changed() {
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
      '<span class="sym"></span><span class="price">—</span><span class="chg"></span><span class="pct"></span>' +
      '<span class="fund"></span><span class="fund pe"></span><span class="fund yld"></span>' +
      '<button class="remove" data-act="remove">×</button>';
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
      change: el.querySelector('.chg')!,
      pct: el.querySelector('.pct')!,
      dot: el.querySelector('.ext-dot')!,
      cap: el.querySelector('.fund')!,
      pe: el.querySelector('.fund.pe')!,
      yld: el.querySelector('.fund.yld')!,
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

  private render() {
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
    const flag = this.flags[symbol];
    const button = row.el.querySelector<HTMLElement>('.flag')!;
    row.el.classList.toggle('flagged', flag !== undefined);
    row.el.style.setProperty('--flag', flag === undefined ? '' : FLAG_COLORS[flag][1]);
    const ticker = parseSymbol(symbol).ticker;
    button.title = flag === undefined ? `Flag ${ticker} ${FLAG_COLORS[this.lastFlag][0].toLowerCase()}` : `Flagged ${FLAG_COLORS[flag][0].toLowerCase()}. Click to remove.`;
    button.setAttribute('aria-label', button.title);
  }

  private clearFlags() {
    const before = this.flags;
    this.flags = {};
    saveFlags(this.flags);
    this.render();
    this.opts.undo('Removed all flags', () => {
      this.flags = { ...before, ...this.flags };
      saveFlags(this.flags);
      this.render();
    });
  }

  // Collapsed lists don't stream: on plans that cap live symbols, that budget goes to the lists on screen.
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

  private setFundamentals(on: boolean) {
    this.showFundamentals = on;
    this.root.classList.toggle('wl-fund', on);
    this.opts.onFundamentals(on);
    void this.loadSummaries();
  }

  // Once a session for each listed stock; the last answer shows meanwhile.
  private async loadSummaries() {
    if (!this.showFundamentals || !this.feed.fetchFundamentalSummaries) {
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
        const price = row.ticker?.price ?? this.saved.get(symbol)?.price;
        if (price !== undefined) {
          this.paintFundamentals(row, symbol, price);
        }
      }
    }
  }

  private paintFundamentals(row: Row, symbol: string, price: number) {
    const s = this.summaries.get(symbol);
    if (!s) {
      return;
    }
    row.cap.textContent = s.shares ? formatUsd(price * s.shares) : '—';
    row.pe.textContent = s.eps !== null && s.eps > 0 ? (price / s.eps).toFixed(1) : '—';
    row.yld.textContent = s.dividendPerShare ? `${((s.dividendPerShare / price) * 100).toFixed(2)}%` : '—';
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
    const prec = pricePrecision(t.price);
    const dir = t.change >= 0 ? 'up' : 'down';
    const value = formatPrice(t.price, prec);
    row.price.textContent = value;
    this.paintDot(row, t.symbol);
    row.change.textContent = `${t.change >= 0 ? '+' : ''}${formatPrice(t.change, prec)}`;
    row.pct.textContent = `${t.changePct >= 0 ? '+' : ''}${t.changePct.toFixed(2)}%`;
    row.change.className = `chg ${dir}`;
    row.pct.className = `pct ${dir}`;
    this.paintFundamentals(row, t.symbol, t.price);
    if (flash && before !== undefined && before !== t.price) {
      row.price.animate([{ backgroundColor: t.price > before ? FLASH_UP : FLASH_DOWN }, { backgroundColor: 'transparent' }], {
        duration: 700,
        easing: 'ease-out',
      });
    }
  }
}
