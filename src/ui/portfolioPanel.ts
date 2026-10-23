import { formatPrice, pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';
import type { Ticker } from '../data/types';
import { removeHolding, setHolding, valuate, type Holding, type Quote } from '../portfolio';
import { escapeHtml } from './html';
import { money, qtyText, signedMoney, tone } from './money';

export interface PortfolioPanelOptions {
  holdings(): Holding[];
  save(holdings: Holding[]): void;
  // The active chart's symbol, which the form edits, and its latest price.
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  onSelect(symbol: string): void;
}

const price = (v: number) => formatPrice(v, pricePrecision(v));
const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;

export class PortfolioPanel {
  private readonly root: HTMLElement;
  private readonly opts: PortfolioPanelOptions;
  private readonly quotes = new Map<string, Quote>();
  private unwatch = () => {};
  private watchKey = '';
  private frame = 0;

  constructor(root: HTMLElement, opts: PortfolioPanelOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="pt-account"></div>
      <form class="pt-ticket" novalidate>
        <div class="pt-head"><strong class="pt-symbol"></strong><span class="pt-last"></span></div>
        <div class="pt-fields">
          <label>Quantity<input name="qty" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <label>Average cost<input name="cost" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
        </div>
        <p class="pt-cost"></p>
        <div class="pf-actions">
          <button class="btn primary pf-save" type="submit"></button>
          <button class="btn" type="button" data-act="remove">Remove</button>
        </div>
      </form>
      <section><h4>Holdings <span class="pt-count"></span></h4><ul class="pt-list" data-list="holdings"></ul></section>`;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.save();
    });
    this.form.addEventListener('input', () => this.renderForm());
    root.addEventListener('click', (e) => this.onClick(e));
    this.fill();
  }

  private get form() {
    return this.root.querySelector<HTMLFormElement>('.pt-ticket')!;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private held(symbol = this.opts.symbol()) {
    return this.opts.holdings().find((h) => h.symbol === symbol);
  }

  private quote(symbol: string): Quote | undefined {
    const q = this.quotes.get(symbol);
    if (q || symbol !== this.opts.symbol()) {
      return q;
    }
    const last = this.opts.chartPrice();
    return last === undefined ? undefined : { price: last };
  }

  // Re-renders at most once a frame: live prices arrive many times a second.
  update() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  symbolChanged() {
    this.fill();
    this.update();
  }

  private fill() {
    const h = this.held();
    this.field('qty').value = h ? String(h.qty) : '';
    this.field('cost').value = h ? String(h.cost) : '';
  }

  private render() {
    const holdings = this.opts.holdings();
    this.watchPrices(holdings);
    const v = valuate(holdings, (s) => this.quote(s));
    const summary = this.root.querySelector<HTMLElement>('.pt-account')!;
    summary.hidden = holdings.length === 0;
    summary.innerHTML =
      `<div><small>Value</small><strong>${money(v.value)}</strong></div>` +
      `<div><small>Gain</small><strong class="${tone(v.gain)}">${signedMoney(v.gain)}</strong><small class="${tone(v.gain)}">${percent(v.gainPct)}</small></div>` +
      `<div><small>Today</small><strong class="${tone(v.today)}">${signedMoney(v.today)}</strong></div>`;
    this.root.querySelector('.pt-count')!.textContent = holdings.length ? String(holdings.length) : '';
    const list = this.root.querySelector<HTMLUListElement>('[data-list=holdings]')!;
    list.innerHTML = v.rows
      .map(
        (r) =>
          `<li data-symbol="${escapeHtml(r.symbol)}"${r.symbol === this.opts.symbol() ? ' class="active"' : ''}>` +
          `<span class="pt-main"><strong>${escapeHtml(tickerOf(r.symbol))}</strong>` +
          `<small>${qtyText(r.qty)} @ ${price(r.cost)} · ${r.share.toFixed(1)}%</small></span>` +
          `<span class="pf-value"><span>${money(r.value)}</span>` +
          `<small class="${tone(r.gain)}">${signedMoney(r.gain)} · ${percent(r.gainPct)}</small></span></li>`,
      )
      .join('');
    list.classList.toggle('empty', holdings.length === 0);
    this.renderForm();
  }

  private watchPrices(holdings: Holding[]) {
    const symbols = [...new Set([this.opts.symbol(), ...holdings.map((h) => h.symbol)])].sort();
    const key = symbols.join(',');
    if (key === this.watchKey) {
      return;
    }
    this.watchKey = key;
    this.unwatch();
    this.unwatch = this.opts.watch(symbols, (t) => {
      this.quotes.set(t.symbol, { price: t.price, change: t.change });
      this.update();
    });
  }

  // The quantity and cost typed in, with an empty cost taken as the current price.
  private entered(): Holding | null {
    const qty = Number(this.field('qty').value);
    const typed = this.field('cost').value;
    const cost = typed === '' ? this.quote(this.opts.symbol())?.price : Number(typed);
    if (!(qty > 0) || !Number.isFinite(qty) || cost === undefined || !(cost >= 0) || !Number.isFinite(cost)) {
      return null;
    }
    return { symbol: this.opts.symbol(), qty, cost };
  }

  private renderForm() {
    const symbol = this.opts.symbol();
    const ticker = tickerOf(symbol);
    const last = this.quote(symbol)?.price;
    this.root.querySelector('.pt-symbol')!.textContent = ticker;
    this.root.querySelector('.pt-last')!.textContent = last === undefined ? '' : price(last);
    this.field('cost').placeholder = last === undefined ? '' : String(last);
    const h = this.entered();
    this.root.querySelector('.pt-cost')!.textContent = h
      ? `Cost ${money(h.qty * h.cost)}${last === undefined ? '' : ` · Value ${money(h.qty * last)}`}`
      : 'Enter what you hold of this symbol at your broker.';
    const held = !!this.held();
    const save = this.root.querySelector<HTMLButtonElement>('.pf-save')!;
    save.textContent = `${held ? 'Update' : 'Add'} ${ticker}`;
    save.disabled = !h;
    this.root.querySelector<HTMLElement>('[data-act=remove]')!.hidden = !held;
  }

  private save() {
    const h = this.entered();
    if (!h) {
      return;
    }
    this.opts.save(setHolding(this.opts.holdings(), h));
    this.fill();
    this.update();
  }

  private onClick(e: Event) {
    const target = e.target as HTMLElement;
    if (target.closest('[data-act=remove]')) {
      this.opts.save(removeHolding(this.opts.holdings(), this.opts.symbol()));
      this.fill();
      this.update();
      return;
    }
    const row = target.closest<HTMLElement>('li[data-symbol]');
    if (row?.dataset.symbol) {
      this.opts.onSelect(row.dataset.symbol);
    }
  }
}
