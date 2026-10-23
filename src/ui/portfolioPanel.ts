import type { Side } from '../../shared/paper';
import { formatPrice, pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';
import type { Ticker } from '../data/types';
import { buy, removeHolding, sell, valuate, type Holding, type Quote } from '../portfolio';
import { escapeHtml } from './html';
import { money, qtyText, signedMoney, tone } from './money';

export interface PortfolioPanelOptions {
  holdings(): Holding[];
  save(holdings: Holding[]): void;
  // The active chart's symbol, which the form starts on, and its latest price.
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  pick(onPick: (symbol: string) => void): void;
  onSelect(symbol: string): void;
}

const price = (v: number) => formatPrice(v, pricePrecision(v));
const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;
const CONFIRM_MS = 4000;
const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

export class PortfolioPanel {
  private readonly root: HTMLElement;
  private readonly opts: PortfolioPanelOptions;
  private readonly quotes = new Map<string, Quote>();
  // The symbol the form records trades in: the chart's, until another is picked or a holding tapped.
  private target: string | null = null;
  private side: Side = 'buy';
  // Remove asks for a second tap, which must follow within CONFIRM_MS.
  private confirming = 0;
  private unwatch = () => {};
  private watchKey = '';
  private frame = 0;

  constructor(root: HTMLElement, opts: PortfolioPanelOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="pt-account"></div>
      <form class="pt-ticket" novalidate>
        <div class="pt-head">
          <button type="button" class="pf-pick" data-act="pick" title="Choose a symbol"><strong class="pt-symbol"></strong>${CHEVRON}</button>
          <span class="pt-last"></span>
        </div>
        <div class="pt-sides" role="radiogroup" aria-label="Side">
          <button type="button" data-side="buy" role="radio">Bought</button>
          <button type="button" data-side="sell" role="radio">Sold</button>
        </div>
        <div class="pt-fields">
          <label>Quantity<input name="qty" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <label>Price<input name="price" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
        </div>
        <p class="pt-cost"></p>
        <button class="btn primary pt-submit" type="submit"></button>
        <div class="pf-links">
          <button type="button" class="btn" data-act="chart">Open chart</button>
          <button type="button" class="btn" data-act="remove">Remove</button>
        </div>
      </form>
      <section><h4>Holdings <span class="pt-count"></span></h4><ul class="pt-list" data-list="holdings"></ul></section>`;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.record();
    });
    this.form.addEventListener('input', () => this.renderForm());
    root.addEventListener('click', (e) => this.onClick(e));
  }

  private get form() {
    return this.root.querySelector<HTMLFormElement>('.pt-ticket')!;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private held(symbol: string) {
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
    this.edit(null);
  }

  private get symbol() {
    return this.target ?? this.opts.symbol();
  }

  private edit(symbol: string | null) {
    this.target = symbol;
    this.cancelRemove();
    this.field('qty').value = '';
    this.field('price').value = '';
    this.update();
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
          `<li data-symbol="${escapeHtml(r.symbol)}"${r.symbol === this.symbol ? ' class="active"' : ''}>` +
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
    const symbols = [...new Set([this.opts.symbol(), this.symbol, ...holdings.map((h) => h.symbol)])].sort();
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

  // The trade typed in, with an empty price taken as the current one.
  private entered(symbol: string): { qty: number; price: number } | null {
    const qty = Number(this.field('qty').value);
    const typed = this.field('price').value;
    const at = typed === '' ? this.quote(symbol)?.price : Number(typed);
    if (!(qty > 0) || !Number.isFinite(qty) || at === undefined || !(at >= 0) || !Number.isFinite(at)) {
      return null;
    }
    return { qty, price: at };
  }

  private renderForm() {
    const symbol = this.symbol;
    const ticker = tickerOf(symbol);
    const last = this.quote(symbol)?.price;
    const held = this.held(symbol);
    if (!held) {
      this.side = 'buy';
    }
    this.root.querySelector('.pt-symbol')!.textContent = ticker;
    this.root.querySelector('.pt-last')!.textContent = last === undefined ? '' : price(last);
    this.field('price').placeholder = last === undefined ? '' : String(last);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-side]')) {
      const on = b.dataset.side === this.side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = b.dataset.side === 'sell' && !held;
    }
    const trade = this.entered(symbol);
    const selling = this.side === 'sell';
    const tooMany = !!held && !!trade && selling && trade.qty > held.qty;
    this.root.querySelector('.pt-cost')!.textContent = this.note(symbol, held, trade, tooMany);
    const submit = this.root.querySelector<HTMLButtonElement>('.pt-submit')!;
    submit.textContent = `Record ${selling ? 'sale' : 'purchase'}${trade ? ` of ${qtyText(trade.qty)} ${ticker}` : ''}`;
    submit.classList.toggle('sell', selling);
    submit.disabled = !trade || tooMany;
    this.root.querySelector<HTMLElement>('[data-act=chart]')!.hidden = symbol === this.opts.symbol();
    const remove = this.root.querySelector<HTMLElement>('[data-act=remove]')!;
    remove.hidden = !held;
    remove.textContent = this.confirming ? `Remove ${ticker}?` : 'Remove';
    remove.classList.toggle('danger', !!this.confirming);
  }

  private note(symbol: string, held: Holding | undefined, trade: { qty: number; price: number } | null, tooMany: boolean) {
    const holding = held ? `You hold ${qtyText(held.qty)} @ ${price(held.cost)}.` : 'Not in your portfolio yet.';
    if (!trade) {
      return holding;
    }
    if (tooMany) {
      return `${holding} You can't sell more than that.`;
    }
    if (this.side === 'sell') {
      return `Proceeds ${money(trade.qty * trade.price)} · ${signedMoney(trade.qty * (trade.price - held!.cost))} on cost`;
    }
    const after = buy(held ? [held] : [], symbol, trade.qty, trade.price)[0];
    return `Cost ${money(trade.qty * trade.price)} · then ${qtyText(after.qty)} @ ${price(after.cost)}`;
  }

  private record() {
    const symbol = this.symbol;
    const trade = this.entered(symbol);
    if (!trade) {
      return;
    }
    const holdings = this.opts.holdings();
    this.opts.save(
      this.side === 'buy' ? buy(holdings, symbol, trade.qty, trade.price) : sell(holdings, symbol, trade.qty),
    );
    this.edit(this.target);
  }

  private cancelRemove() {
    if (this.confirming) {
      clearTimeout(this.confirming);
      this.confirming = 0;
      this.update();
    }
  }

  private onClick(e: Event) {
    const target = e.target as HTMLElement;
    const side = target.closest<HTMLElement>('[data-side]')?.dataset.side as Side | undefined;
    if (side) {
      this.side = side;
      this.renderForm();
      return;
    }
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'remove' && !this.confirming) {
      this.confirming = window.setTimeout(() => this.cancelRemove(), CONFIRM_MS);
      this.renderForm();
      return;
    }
    this.cancelRemove();
    if (act === 'pick') {
      this.opts.pick((symbol) => this.edit(symbol));
    } else if (act === 'chart') {
      this.opts.onSelect(this.symbol);
    } else if (act === 'remove') {
      this.opts.save(removeHolding(this.opts.holdings(), this.symbol));
      this.edit(this.target);
    } else {
      const row = target.closest<HTMLElement>('li[data-symbol]');
      if (row?.dataset.symbol) {
        this.edit(row.dataset.symbol);
        this.form.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}
