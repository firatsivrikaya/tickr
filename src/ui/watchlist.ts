import { formatPrice, pricePrecision } from '../chart/format';
import type { DataFeed } from '../data/types';

interface Row {
  el: HTMLLIElement;
  price: HTMLSpanElement;
  change: HTMLSpanElement;
}

export interface WatchlistOptions {
  symbols: string[];
  onSelect: (symbol: string) => void;
  onChange: (symbols: string[]) => void;
}

export class Watchlist {
  private symbols: string[];
  private rows = new Map<string, Row>();
  private active = '';
  private unsubscribe = () => {};

  constructor(
    private readonly listEl: HTMLUListElement,
    private readonly feed: DataFeed,
    private readonly opts: WatchlistOptions,
  ) {
    this.symbols = [...opts.symbols];
    listEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const li = target.closest('li');
      const symbol = li?.dataset.symbol;
      if (!symbol) return;
      if (target.closest('.remove')) this.remove(symbol);
      else opts.onSelect(symbol);
    });
    this.render();
  }

  add(symbol: string) {
    if (this.symbols.includes(symbol)) return;
    this.symbols.push(symbol);
    this.changed();
  }

  remove(symbol: string) {
    this.symbols = this.symbols.filter((s) => s !== symbol);
    this.changed();
  }

  setActive(symbol: string) {
    this.active = symbol;
    for (const [s, row] of this.rows) row.el.classList.toggle('active', s === symbol);
  }

  private changed() {
    this.opts.onChange([...this.symbols]);
    this.render();
  }

  private render() {
    this.rows.clear();
    const items = this.symbols.map((symbol) => {
      const el = document.createElement('li');
      el.dataset.symbol = symbol;
      el.classList.toggle('active', symbol === this.active);
      el.innerHTML = `
        <span class="sym"></span>
        <span class="price">—</span>
        <span class="change"></span>
        <button class="remove" title="Remove" aria-label="Remove ${symbol}">×</button>`;
      el.querySelector('.sym')!.textContent = symbol;
      this.rows.set(symbol, {
        el,
        price: el.querySelector('.price')!,
        change: el.querySelector('.change')!,
      });
      return el;
    });
    this.listEl.replaceChildren(...items);

    this.unsubscribe();
    this.unsubscribe = this.feed.subscribeTickers(this.symbols, (t) => {
      const row = this.rows.get(t.symbol);
      if (!row) return;
      row.price.textContent = formatPrice(t.price, pricePrecision(t.price));
      row.change.textContent = `${t.changePct >= 0 ? '+' : ''}${t.changePct.toFixed(2)}%`;
      row.change.className = `change ${t.changePct >= 0 ? 'up' : 'down'}`;
    });
  }
}
