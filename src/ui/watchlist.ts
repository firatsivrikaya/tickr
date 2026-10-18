import { newId } from '../chart/drawings';
import { formatPrice, pricePrecision } from '../chart/format';
import { parseSymbol } from '../data/symbols';
import type { DataFeed, Ticker } from '../data/types';
import type { WatchlistData } from '../store';
import { copyText, showContextMenu, type MenuItem } from './contextMenu';

type SortKey = 'symbol' | 'price' | 'change' | 'changePct';

export const SYMBOL_DRAG_TYPE = 'application/x-tickr-symbol';

export interface WatchlistOptions {
  lists: WatchlistData[];
  activeId: string;
  onSelect(symbol: string): void;
  onChange(lists: WatchlistData[], activeId: string): void;
  pickSymbol(onPick: (symbol: string) => void): void;
  prompt(title: string, initial?: string): Promise<string | null>;
  undo(title: string, restore: () => void): void;
}

interface Row {
  el: HTMLLIElement;
  price: HTMLSpanElement;
  change: HTMLSpanElement;
  pct: HTMLSpanElement;
  ticker?: Ticker;
}

const FLASH_UP = 'rgba(38, 182, 127, 0.28)';
const FLASH_DOWN = 'rgba(239, 79, 95, 0.28)';

export class Watchlist {
  private lists: WatchlistData[];
  private activeId: string;
  private readonly rows = new Map<string, Row>();
  private readonly tickers = new Map<string, Ticker>();
  private readonly pending = new Map<string, Ticker>();
  private current = '';
  private sort: { key: SortKey; dir: 1 | -1 } | null = null;
  private dragging: string | null = null;
  private frame = 0;
  private unsubscribe = () => {};
  private readonly select: HTMLSelectElement;
  private readonly menu: HTMLElement;
  private readonly list: HTMLUListElement;
  private readonly cols: HTMLElement;

  constructor(
    root: HTMLElement,
    private readonly feed: DataFeed,
    private readonly opts: WatchlistOptions,
  ) {
    this.lists = opts.lists.map((l) => ({ ...l, symbols: [...l.symbols] }));
    this.activeId = opts.activeId;
    this.select = root.querySelector('.wl-select')!;
    this.menu = root.querySelector('.wl-menu')!;
    this.list = root.querySelector('.wl-list')!;
    this.cols = root.querySelector('.wl-cols')!;

    this.select.addEventListener('change', () => {
      this.activeId = this.select.value;
      this.changed();
    });
    root.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('click', (e) => {
      if (!this.menu.hidden && !(e.target as HTMLElement).closest('.wl-menu, [data-act=menu]')) this.menu.hidden = true;
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.list.addEventListener('dragstart', (e) => {
      const symbol = (e.target as HTMLElement).closest<HTMLElement>('li[data-symbol]')?.dataset.symbol;
      if (!symbol || !e.dataTransfer) return;
      e.dataTransfer.setData(SYMBOL_DRAG_TYPE, symbol);
      e.dataTransfer.setData('text/plain', parseSymbol(symbol).ticker);
      e.dataTransfer.effectAllowed = 'copyMove';
      this.dragging = symbol;
    });
    this.list.addEventListener('dragover', (e) => {
      const target = this.dropTarget(e);
      this.markDrop(target);
      if (!target || !e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    this.list.addEventListener('dragleave', (e) => {
      if (!this.list.contains(e.relatedTarget as Node | null)) this.markDrop(null);
    });
    this.list.addEventListener('drop', (e) => {
      const target = this.dropTarget(e);
      this.markDrop(null);
      if (!target || !this.dragging) return;
      e.preventDefault();
      this.move(this.dragging, target.symbol, target.after);
    });
    this.list.addEventListener('dragend', () => {
      this.dragging = null;
      this.markDrop(null);
    });
    this.renderSelect();
    this.render();
  }

  setActive(symbol: string) {
    this.current = symbol;
    for (const [s, row] of this.rows) row.el.classList.toggle('active', s === symbol);
    this.rows.get(symbol)?.el.scrollIntoView({ block: 'nearest' });
  }

  get activeName() {
    return this.active.name;
  }

  has(symbol: string) {
    return this.active.symbols.includes(symbol);
  }

  add(symbol: string) {
    this.addTo(this.activeId, symbol);
  }

  private get active() {
    return this.lists.find((l) => l.id === this.activeId) ?? this.lists[0];
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    const sort = target.closest<HTMLElement>('[data-sort]')?.dataset.sort as SortKey | undefined;
    const li = target.closest<HTMLLIElement>('li[data-symbol]');

    if (act === 'add') this.opts.pickSymbol((s) => this.add(s));
    else if (act === 'menu') this.menu.hidden = !this.menu.hidden;
    else if (act === 'new') void this.newList();
    else if (act === 'rename') void this.renameList();
    else if (act === 'delete') this.deleteList();
    else if (act === 'remove' && li) this.removeSymbol(li.dataset.symbol!);
    else if (sort) this.toggleSort(sort);
    else if (li) {
      this.list.focus({ preventScroll: true });
      this.opts.onSelect(li.dataset.symbol!);
    }
    if (act && act !== 'menu') this.menu.hidden = true;
  }

  private onKey(e: KeyboardEvent) {
    const order = this.order();
    const i = order.indexOf(this.current);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = order[Math.max(0, Math.min(order.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next && next !== this.current) this.opts.onSelect(next);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && i >= 0) {
      e.preventDefault();
      this.removeSymbol(this.current);
    }
  }

  private addTo(listId: string, symbol: string) {
    const list = this.lists.find((l) => l.id === listId);
    if (!list || list.symbols.includes(symbol)) return;
    list.symbols.push(symbol);
    this.changed();
  }

  private onContextMenu(e: MouseEvent) {
    const li = (e.target as HTMLElement).closest<HTMLLIElement>('li[data-symbol]');
    if (!li) return;
    e.preventDefault();
    const symbol = li.dataset.symbol!;
    const others: MenuItem[] = this.lists
      .filter((l) => l.id !== this.activeId)
      .map((l) => ({ label: `Add to ${l.name}`, disabled: l.symbols.includes(symbol), action: () => this.addTo(l.id, symbol) }));
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Open chart', action: () => this.opts.onSelect(symbol) },
      { label: 'Copy symbol', action: () => copyText(parseSymbol(symbol).ticker) },
      ...(others.length ? ['separator' as const, ...others] : []),
      'separator',
      { label: 'Remove from list', hint: 'Del', danger: true, action: () => this.removeSymbol(symbol) },
    ]);
  }

  // Manual order only makes sense while the list isn't sorted by a column.
  private dropTarget(e: DragEvent) {
    if (!this.dragging || this.sort) return null;
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-symbol]');
    if (!li) return null;
    const box = li.getBoundingClientRect();
    return { el: li, symbol: li.dataset.symbol!, after: e.clientY > box.top + box.height / 2 };
  }

  private markDrop(target: { el: HTMLElement; after: boolean } | null) {
    for (const li of this.list.querySelectorAll('.drop-before, .drop-after')) li.classList.remove('drop-before', 'drop-after');
    target?.el.classList.add(target.after ? 'drop-after' : 'drop-before');
  }

  private move(symbol: string, target: string, after: boolean) {
    if (symbol === target) return;
    const symbols = this.active.symbols.filter((s) => s !== symbol);
    const at = symbols.indexOf(target);
    if (at < 0) return;
    symbols.splice(at + (after ? 1 : 0), 0, symbol);
    this.active.symbols = symbols;
    this.opts.onChange(
      this.lists.map((l) => ({ ...l, symbols: [...l.symbols] })),
      this.activeId,
    );
    this.reorder();
  }

  private removeSymbol(symbol: string) {
    const list = this.active;
    const at = list.symbols.indexOf(symbol);
    if (at < 0) return;
    list.symbols = list.symbols.filter((s) => s !== symbol);
    this.changed();
    this.opts.undo(`Removed ${parseSymbol(symbol).ticker} from ${list.name}`, () => {
      if (!this.lists.includes(list) || list.symbols.includes(symbol)) return;
      list.symbols.splice(Math.min(at, list.symbols.length), 0, symbol);
      this.changed();
    });
  }

  private async newList() {
    const name = await this.opts.prompt('New watchlist', '');
    if (!name) return;
    const list = { id: newId(), name, symbols: [] };
    this.lists.push(list);
    this.activeId = list.id;
    this.changed();
  }

  private async renameList() {
    const name = await this.opts.prompt('Rename watchlist', this.active.name);
    if (!name) return;
    this.active.name = name;
    this.changed();
  }

  private deleteList() {
    if (this.lists.length === 1) return;
    const list = this.active;
    const at = this.lists.indexOf(list);
    this.lists = this.lists.filter((l) => l !== list);
    this.activeId = this.lists[0].id;
    this.changed();
    this.opts.undo(`Deleted watchlist ${list.name}`, () => {
      if (this.lists.includes(list)) return;
      this.lists.splice(Math.min(at, this.lists.length), 0, list);
      this.activeId = list.id;
      this.changed();
    });
  }

  private toggleSort(key: SortKey) {
    if (this.sort?.key !== key) this.sort = { key, dir: key === 'symbol' ? 1 : -1 };
    else if (this.sort.dir === (key === 'symbol' ? 1 : -1)) this.sort = { key, dir: key === 'symbol' ? -1 : 1 };
    else this.sort = null;
    const sort = this.sort;
    for (const b of this.cols.querySelectorAll<HTMLElement>('[data-sort]')) {
      b.dataset.dir = sort && sort.key === b.dataset.sort ? (sort.dir === 1 ? 'asc' : 'desc') : '';
    }
    this.reorder();
  }

  private order(): string[] {
    const symbols = [...this.active.symbols];
    if (!this.sort) return symbols;
    const { key, dir } = this.sort;
    const value = (s: string) => (key === 'symbol' ? parseSymbol(s).ticker : (this.tickers.get(s)?.[key] ?? NaN));
    return symbols.sort((a, b) => {
      const [va, vb] = [value(a), value(b)];
      if (typeof va === 'string' || typeof vb === 'string') return dir * String(va).localeCompare(String(vb));
      if (Number.isNaN(va)) return 1;
      if (Number.isNaN(vb)) return -1;
      return dir * (va - vb);
    });
  }

  private reorder() {
    for (const s of this.order()) {
      const row = this.rows.get(s);
      if (row) this.list.appendChild(row.el);
    }
  }

  private changed() {
    this.opts.onChange(
      this.lists.map((l) => ({ ...l, symbols: [...l.symbols] })),
      this.activeId,
    );
    this.renderSelect();
    this.render();
  }

  private renderSelect() {
    this.select.replaceChildren(
      ...this.lists.map((l) => {
        const o = document.createElement('option');
        o.value = l.id;
        o.textContent = `${l.name} (${l.symbols.length})`;
        o.selected = l.id === this.activeId;
        return o;
      }),
    );
    this.menu.querySelector<HTMLButtonElement>('[data-act=delete]')!.disabled = this.lists.length === 1;
  }

  private render() {
    const symbols = this.active.symbols;
    const keep = new Set(symbols);
    for (const s of [...this.rows.keys()]) if (!keep.has(s)) this.rows.delete(s);

    for (const symbol of symbols) {
      if (this.rows.has(symbol)) continue;
      const el = document.createElement('li');
      el.draggable = true;
      el.dataset.symbol = symbol;
      el.innerHTML =
        '<span class="sym"></span><span class="price">—</span><span class="chg"></span><span class="pct"></span>' +
        `<button class="remove" data-act="remove" title="Remove" aria-label="Remove ${symbol}">×</button>`;
      const { ticker, exchange, market } = parseSymbol(symbol);
      el.querySelector('.sym')!.innerHTML = '<span class="ticker"></span>';
      el.querySelector('.sym .ticker')!.textContent = ticker;
      if (market === 'us') el.querySelector('.sym')!.insertAdjacentHTML('beforeend', `<span class="badge">${exchange}</span>`);
      const row: Row = { el, price: el.querySelector('.price')!, change: el.querySelector('.chg')!, pct: el.querySelector('.pct')! };
      this.rows.set(symbol, row);
      const known = this.tickers.get(symbol);
      if (known) this.paint(row, known, false);
    }
    this.list.replaceChildren(...this.order().map((s) => this.rows.get(s)!.el));
    this.list.classList.toggle('empty', symbols.length === 0);
    this.setActive(this.current);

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
      const row = this.rows.get(t.symbol);
      if (row) this.paint(row, t, true);
    }
    this.pending.clear();
    if (this.sort && this.sort.key !== 'symbol') this.reorder();
  }

  private paint(row: Row, t: Ticker, flash: boolean) {
    const before = row.ticker?.price;
    row.ticker = t;
    const prec = pricePrecision(t.price);
    const dir = t.change >= 0 ? 'up' : 'down';
    row.price.textContent = formatPrice(t.price, prec);
    row.change.textContent = `${t.change >= 0 ? '+' : ''}${formatPrice(t.change, prec)}`;
    row.pct.textContent = `${t.changePct >= 0 ? '+' : ''}${t.changePct.toFixed(2)}%`;
    row.change.className = `chg ${dir}`;
    row.pct.className = `pct ${dir}`;
    if (flash && before !== undefined && before !== t.price) {
      row.price.animate([{ backgroundColor: t.price > before ? FLASH_UP : FLASH_DOWN }, { backgroundColor: 'transparent' }], {
        duration: 700,
        easing: 'ease-out',
      });
    }
  }
}
