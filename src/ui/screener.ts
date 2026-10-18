import { formatPrice, pricePrecision } from '../chart/format';
import type { ScreenerListener, ScreenerRow } from '../data/screener';
import type { Market } from '../data/symbols';
import type { ConnectionState } from '../data/types';
import { showContextMenu } from './contextMenu';
import { applyQuery, formatUsd, type ScreenerQuery, type ScreenerSortKey } from './screenerQuery';
import { SYMBOL_DRAG_TYPE } from './watchlist';

export interface ScreenerOptions {
  start(market: Market, onRows: ScreenerListener, onState: (s: ConnectionState) => void): (() => void) | null;
  onSelect(symbol: string): void;
  watchlist: { name(): string; has(symbol: string): boolean; add(symbol: string): void };
}

interface Prefs extends ScreenerQuery {
  market: Market;
}

interface Slot {
  el: HTMLDivElement;
  ticker: HTMLSpanElement;
  quote: HTMLSpanElement;
  price: HTMLSpanElement;
  pct: HTMLSpanElement;
  volume: HTMLSpanElement;
  range: HTMLSpanElement;
  shown: { id: string; price: string; pct: string; volume: string; range: number; index: number };
}

const ROW_H = 30;
const OVERSCAN = 6;
// Keeps the stream alive briefly after the tab is hidden, so flipping between tabs doesn't refetch every pair.
const IDLE_STOP_MS = 30_000;
const PREFS_KEY = 'tickr:screener:v1';
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY', ''];
const SORT_KEYS: ScreenerSortKey[] = ['ticker', 'price', 'changePct', 'volumeUsd', 'range'];
const DEFAULTS: Prefs = { market: 'crypto', quote: 'USDT', text: '', minVolume: 1e6, sort: 'volumeUsd', dir: -1 };

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    return {
      ...DEFAULTS,
      market: saved.market === 'us' ? 'us' : 'crypto',
      quote: typeof saved.quote === 'string' && QUOTES.includes(saved.quote) ? saved.quote : DEFAULTS.quote,
      minVolume: typeof saved.minVolume === 'number' && saved.minVolume >= 0 ? saved.minVolume : DEFAULTS.minVolume,
      sort: saved.sort && SORT_KEYS.includes(saved.sort) ? saved.sort : DEFAULTS.sort,
      dir: saved.dir === 1 ? 1 : -1,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function savePrefs({ text: _, ...prefs }: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

export class Screener {
  private readonly prefs = loadPrefs();
  private readonly list: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly status: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly slots: Slot[] = [];
  private rows: ScreenerRow[] = [];
  private view: ScreenerRow[] = [];
  private activeId: string | null = null;
  private state: ConnectionState | 'unsupported' = 'connecting';
  private stop: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  private dirty = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: ScreenerOptions,
  ) {
    this.list = root.querySelector('.sc-list')!;
    this.spacer = root.querySelector('.sc-spacer')!;
    this.status = root.querySelector('.sc-status')!;
    this.empty = root.querySelector('.sc-empty')!;

    const market = root.querySelector<HTMLSelectElement>('.sc-market')!;
    market.value = this.prefs.market;
    market.addEventListener('change', () => {
      this.prefs.market = market.value as Market;
      this.persist();
      this.restart();
    });
    const search = root.querySelector<HTMLInputElement>('.sc-search')!;
    search.addEventListener('input', () => {
      this.prefs.text = search.value;
      this.refilter();
    });
    const volume = root.querySelector<HTMLSelectElement>('.sc-volume')!;
    volume.value = String(this.prefs.minVolume);
    if (volume.selectedIndex < 0) volume.value = String((this.prefs.minVolume = DEFAULTS.minVolume));
    volume.addEventListener('change', () => {
      this.prefs.minVolume = Number(volume.value);
      this.persist();
      this.refilter();
    });
    const quotes = root.querySelector<HTMLElement>('.sc-quotes')!;
    quotes.replaceChildren(
      ...QUOTES.map((q) => {
        const b = document.createElement('button');
        b.textContent = q || 'All';
        b.dataset.quote = q;
        b.setAttribute('role', 'radio');
        return b;
      }),
    );
    quotes.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-quote]');
      if (!b) return;
      this.prefs.quote = b.dataset.quote!;
      this.persist();
      this.refilter();
    });
    root.querySelector('.sc-cols')!.addEventListener('click', (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sort]')?.dataset.sort as ScreenerSortKey | undefined;
      if (!key) return;
      if (this.prefs.sort === key) this.prefs.dir = this.prefs.dir === 1 ? -1 : 1;
      else [this.prefs.sort, this.prefs.dir] = [key, key === 'ticker' ? 1 : -1];
      this.persist();
      this.refilter();
    });

    this.list.addEventListener('scroll', () => this.schedule());
    this.list.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (!id) return;
      this.setActive(id);
      this.opts.onSelect(id);
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.list.addEventListener('dragstart', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (!id || !e.dataTransfer) return;
      e.dataTransfer.setData(SYMBOL_DRAG_TYPE, id);
      e.dataTransfer.setData('text/plain', this.rows.find((r) => r.id === id)?.ticker ?? id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    new ResizeObserver(() => this.onVisibility()).observe(this.list);
    this.renderControls();
  }

  private onVisibility() {
    const visible = this.list.clientHeight > 0;
    clearTimeout(this.idleTimer);
    if (visible) {
      if (!this.stop && this.state !== 'unsupported') this.restart();
      this.schedule();
    } else if (this.stop) {
      this.idleTimer = setTimeout(() => this.halt(), IDLE_STOP_MS);
    }
  }

  private halt() {
    this.stop?.();
    this.stop = null;
  }

  private restart() {
    this.halt();
    this.rows = [];
    this.state = 'connecting';
    const stop = this.opts.start(
      this.prefs.market,
      (rows) => {
        this.rows = rows;
        this.refilter();
      },
      (state) => {
        this.state = state;
        this.renderStatus();
      },
    );
    this.stop = stop;
    if (!stop) this.state = 'unsupported';
    this.refilter();
  }

  private persist() {
    savePrefs(this.prefs);
    this.renderControls();
  }

  private refilter() {
    this.view = applyQuery(this.rows, this.prefs);
    this.spacer.style.height = `${this.view.length * ROW_H}px`;
    this.list.classList.toggle('show-quote', !this.prefs.quote);
    this.list.setAttribute('aria-rowcount', String(this.view.length));
    this.renderStatus();
    this.schedule();
  }

  private schedule() {
    this.dirty = true;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dirty) this.renderWindow();
    });
  }

  private renderControls() {
    for (const b of this.root.querySelectorAll<HTMLElement>('.sc-quotes [data-quote]')) {
      const on = b.dataset.quote === this.prefs.quote;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    for (const b of this.root.querySelectorAll<HTMLElement>('.sc-cols [data-sort]')) {
      const on = b.dataset.sort === this.prefs.sort;
      b.dataset.dir = on ? (this.prefs.dir === 1 ? 'asc' : 'desc') : '';
      b.setAttribute('aria-sort', on ? (this.prefs.dir === 1 ? 'ascending' : 'descending') : 'none');
    }
  }

  private renderStatus() {
    const { state } = this;
    const text =
      state === 'unsupported'
        ? ''
        : !this.rows.length
          ? state === 'closed'
            ? 'Can’t reach the market. Retrying…'
            : 'Loading every pair…'
          : state === 'closed'
            ? 'Reconnecting. Prices may be stale'
            : `${this.view.length.toLocaleString('en-US')} of ${this.rows.length.toLocaleString('en-US')} pairs`;
    this.status.className = `sc-status ${state === 'open' && this.rows.length ? 'open' : state === 'closed' ? 'closed' : ''}`;
    this.status.querySelector('span')!.textContent = text;
    this.list.classList.toggle('stale', state === 'closed' && this.rows.length > 0);
    this.empty.hidden = state !== 'unsupported' && (this.view.length > 0 || this.rows.length === 0);
    this.empty.textContent = state === 'unsupported' ? 'Screener covers crypto for now.' : 'No pairs match these filters.';
  }

  private renderWindow() {
    this.dirty = false;
    const height = this.list.clientHeight;
    if (height === 0) return;
    const first = Math.max(0, Math.floor(this.list.scrollTop / ROW_H) - OVERSCAN);
    const count = Math.ceil(height / ROW_H) + OVERSCAN * 2;
    while (this.slots.length < count) this.slots.push(this.createSlot());
    let activeSlot: Slot | null = null;
    this.slots.forEach((slot, j) => {
      const index = first + j;
      const row = this.view[index];
      slot.el.hidden = !row || j >= count;
      if (slot.el.hidden || !row) return;
      this.paint(slot, row, index);
      const active = row.id === this.activeId;
      slot.el.classList.toggle('active', active);
      slot.el.setAttribute('aria-selected', String(active));
      if (active) activeSlot = slot;
    });
    if (activeSlot) this.list.setAttribute('aria-activedescendant', (activeSlot as Slot).el.id);
    else this.list.removeAttribute('aria-activedescendant');
  }

  private createSlot(): Slot {
    const el = document.createElement('div');
    el.className = 'sc-row';
    el.id = `sc-row-${this.slots.length}`;
    el.setAttribute('role', 'row');
    el.draggable = true;
    el.innerHTML =
      '<span class="sc-sym" role="gridcell"><span class="ticker"></span><span class="quote"></span></span>' +
      '<span class="sc-price" role="gridcell"></span><span class="sc-pct" role="gridcell"></span>' +
      '<span class="sc-vol" role="gridcell"></span><span class="sc-range" role="gridcell"></span>';
    this.spacer.appendChild(el);
    const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
    return {
      el,
      ticker: q('.ticker'),
      quote: q('.quote'),
      price: q('.sc-price'),
      pct: q('.sc-pct'),
      volume: q('.sc-vol'),
      range: q('.sc-range'),
      shown: { id: '', price: '', pct: '', volume: '', range: NaN, index: -1 },
    };
  }

  // Writes only what changed since the slot last painted, so a tick touches a handful of text nodes.
  private paint(slot: Slot, row: ScreenerRow, index: number) {
    const { shown } = slot;
    if (shown.index !== index) {
      slot.el.style.transform = `translateY(${index * ROW_H}px)`;
      slot.el.setAttribute('aria-rowindex', String(index + 1));
      shown.index = index;
    }
    if (shown.id !== row.id) {
      slot.el.dataset.symbol = row.id;
      slot.ticker.textContent = row.base;
      slot.quote.textContent = row.quote ? `/${row.quote}` : '';
      shown.id = row.id;
    }
    const price = formatPrice(row.price, pricePrecision(row.price));
    if (shown.price !== price) slot.price.textContent = shown.price = price;
    const pct = `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`;
    if (shown.pct !== pct) {
      slot.pct.textContent = shown.pct = pct;
      slot.pct.className = `sc-pct ${row.changePct > 0 ? 'up' : row.changePct < 0 ? 'down' : ''}`;
    }
    const volume = formatUsd(row.volumeUsd);
    if (shown.volume !== volume) slot.volume.textContent = shown.volume = volume;
    if (!Object.is(shown.range, row.range)) {
      shown.range = row.range;
      slot.range.style.setProperty('--pos', Number.isNaN(row.range) ? '0.5' : String(row.range));
      slot.range.classList.toggle('flat', Number.isNaN(row.range));
      slot.range.title = Number.isNaN(row.range) ? 'No range today' : `${Math.round(row.range * 100)}% of today’s range`;
    }
  }

  private setActive(id: string) {
    this.activeId = id;
    this.schedule();
  }

  private onKey(e: KeyboardEvent) {
    if (!this.view.length) return;
    const page = Math.max(1, Math.floor(this.list.clientHeight / ROW_H) - 1);
    const at = this.view.findIndex((r) => r.id === this.activeId);
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    let next: number;
    if (e.key in moves) next = at < 0 ? 0 : at + moves[e.key];
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = this.view.length - 1;
    else if (e.key === 'Enter' && at >= 0) {
      e.preventDefault();
      this.opts.onSelect(this.view[at].id);
      return;
    } else return;
    e.preventDefault();
    next = Math.max(0, Math.min(this.view.length - 1, next));
    this.setActive(this.view[next].id);
    const top = next * ROW_H;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    else if (top + ROW_H > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = top + ROW_H - this.list.clientHeight;
  }

  private onContextMenu(e: MouseEvent) {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
    if (!id) return;
    e.preventDefault();
    this.setActive(id);
    const { watchlist } = this.opts;
    const listed = watchlist.has(id);
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Open chart', action: () => this.opts.onSelect(id) },
      {
        label: listed ? `In ${watchlist.name()}` : `Add to ${watchlist.name()}`,
        disabled: listed,
        action: () => watchlist.add(id),
      },
    ]);
  }
}
