import { formatPrice, pricePrecision } from '../chart/format';
import type { SymbolInfo } from '../data/symbols';
import { tickerOf } from '../data/symbols';
import type { Candle, Ticker } from '../data/types';
import {
  heldBefore,
  history,
  holdingsOf,
  newTradeId,
  putTrade,
  removeSymbol,
  removeTrade,
  valuate,
  type Holding,
  type Quote,
  type Trade,
} from '../portfolio';
import { read, write } from '../storage';
import { DatePicker, isoDate } from './datePicker';
import { escapeHtml } from './html';
import { money, parseDecimal, qtyText, signedMoney, tone } from './money';
import { PortfolioChart, RANGES, type Range } from './portfolioChart';

export interface PortfolioPanelOptions {
  trades(): Trade[];
  save(trades: Trade[]): void;
  // The active chart's symbol, which the form starts on, and its latest price.
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  search(query: string): Promise<SymbolInfo[]>;
  // Daily bars of a symbol, the latest `limit` of them.
  daily(symbol: string, limit: number): Promise<Candle[]>;
  onSelect(symbol: string): void;
}

const price = (v: number) => formatPrice(v, pricePrecision(v));
const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`;
const CONFIRM_MS = 4000;
const RANGE_KEY = 'tickr:portfolio:range';
const DAY = 86_400_000;
// Daily closes are fetched again after this long, as today's bar moves.
const CLOSES_MS = 30 * 60_000;
const SUGGESTIONS = 6;
const MAX_DAYS = 1000;

const dateInput = (t: number) => isoDate(new Date(t));
const dayText = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export class PortfolioPanel {
  private readonly root: HTMLElement;
  private readonly opts: PortfolioPanelOptions;
  private readonly quotes = new Map<string, Quote>();
  private readonly closes = new Map<string, { at: number; days: number; bars: Candle[] }>();
  private readonly chart: PortfolioChart;
  private range: Range = RANGES.includes(read<Range>(RANGE_KEY) as Range) ? (read<Range>(RANGE_KEY) as Range) : '3M';
  // The symbol the form records trades in: the chart's, until another is typed or a holding tapped.
  private target: string | null = null;
  private side: Trade['side'] = 'buy';
  private editing: Trade | null = null;
  // What asks for a second tap (a holding's symbol or a trade's id), which must follow within CONFIRM_MS.
  private confirming: { what: string; timer: number } | null = null;
  private suggestions: SymbolInfo[] = [];
  private searchTimer = 0;
  private historyKey = '';
  private readonly loadingCloses = new Set<string>();
  private unwatch = () => {};
  private watchKey = '';
  private frame = 0;
  private readonly date = new DatePicker({
    label: 'Day of the trade',
    max: () => dateInput(Date.now()),
    onChange: () => this.renderForm(),
  });

  constructor(root: HTMLElement, opts: PortfolioPanelOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="pt-account"></div>
      <section class="pf-chart" hidden>
        <div class="search-tabs pf-ranges" role="group" aria-label="Range">${RANGES.map((r) => `<button type="button" data-range="${r}">${r}</button>`).join('')}</div>
        <div class="pf-chart-head">
          <p class="pf-readout"></p>
          <div class="pf-legend"><span class="pf-key value"></span>Value<span class="pf-key invested"></span>Put in</div>
        </div>
        <canvas class="pf-canvas" aria-label="Portfolio value over time"></canvas>
      </section>
      <form class="pt-ticket" novalidate>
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
        </div>
        <p class="pt-cost"></p>
        <button class="btn primary pt-submit" type="submit"></button>
        <div class="pf-links">
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          <button type="button" class="btn" data-act="chart">Open chart</button>
          <button type="button" class="btn" data-act="remove">Remove</button>
        </div>
      </form>
      <section><h4>Holdings <span class="pt-count"></span></h4><ul class="pt-list" data-list="holdings"></ul></section>
      <section><h4>Trades <span class="pt-count pf-trade-count"></span></h4><ul class="pt-list" data-list="trades"></ul></section>`;
    this.chart = new PortfolioChart(root.querySelector('.pf-canvas')!, root.querySelector('.pf-readout')!, this.range);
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
    const symbol = this.field('symbol');
    symbol.addEventListener('focus', () => symbol.select());
    symbol.addEventListener('keydown', (e) => this.onSymbolKey(e));
    symbol.addEventListener('blur', () => setTimeout(() => this.closeSuggestions(true), 150));
    root.addEventListener('click', (e) => this.onClick(e));
    new ResizeObserver(() => this.chart.draw()).observe(root.querySelector('.pf-canvas')!);
    root.querySelector('.pf-date')!.replaceWith(this.date.el);
    this.date.value = dateInput(Date.now());
  }

  private get form() {
    return this.root.querySelector<HTMLFormElement>('.pt-ticket')!;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private get holdings() {
    return holdingsOf(this.opts.trades());
  }

  private held(symbol: string, holdings = this.holdings) {
    return holdings.find((h) => h.symbol === symbol);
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
    this.field('qty').value = trade ? String(trade.qty) : '';
    this.field('price').value = trade ? String(trade.price) : '';
    this.date.value = dateInput(trade?.time ?? Date.now());
    this.field('symbol').value = tickerOf(this.symbol);
    this.update();
  }

  private render() {
    const trades = this.opts.trades();
    const holdings = holdingsOf(trades);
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
    this.renderTrades(trades);
    this.renderForm();
    void this.renderHistory(trades);
  }

  private renderTrades(trades: Trade[]) {
    const list = this.root.querySelector<HTMLUListElement>('[data-list=trades]')!;
    this.root.querySelector('.pf-trade-count')!.textContent = trades.length ? String(trades.length) : '';
    list.innerHTML = [...trades]
      .sort((a, b) => b.time - a.time)
      .map((t) => {
        const asking = this.confirming?.what === t.id;
        return (
          `<li data-trade="${escapeHtml(t.id)}"${this.editing?.id === t.id ? ' class="active"' : ''}>` +
          `<span class="pt-main"><strong>${escapeHtml(tickerOf(t.symbol))} <span class="pf-side ${t.side}">${t.side === 'buy' ? 'Bought' : 'Sold'}</span></strong>` +
          `<small>${dayText(t.time)} · ${qtyText(t.qty)} @ ${price(t.price)}</small></span>` +
          `<span class="pf-value"><span>${money(t.qty * t.price)}</span></span>` +
          `<button type="button" class="btn pf-delete${asking ? ' danger' : ''}" data-delete="${escapeHtml(t.id)}" ` +
          `aria-label="Delete this trade">${asking ? 'Delete?' : '×'}</button></li>`
        );
      })
      .join('');
    list.classList.toggle('empty', trades.length === 0);
  }

  // Daily closes for every symbol traded, from the first trade on, then the value line for the chosen range.
  private async renderHistory(trades: Trade[]) {
    const section = this.root.querySelector<HTMLElement>('.pf-chart')!;
    section.hidden = trades.length === 0;
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-range]')) {
      b.classList.toggle('active', b.dataset.range === this.range);
      b.setAttribute('aria-pressed', String(b.dataset.range === this.range));
    }
    if (!trades.length) {
      return;
    }
    const now = Date.now();
    const first = Math.min(...trades.map((t) => t.time));
    const days = Math.min(MAX_DAYS, Math.ceil((now - first) / DAY) + 3);
    const symbols = [...new Set(trades.map((t) => t.symbol))];
    const key = `${JSON.stringify(trades)}|${this.range}`;
    const stale = symbols.filter((s) => {
      const c = this.closes.get(s);
      return !c || now - c.at > CLOSES_MS || c.days < days;
    });
    if (key === this.historyKey && !stale.length) {
      return;
    }
    this.historyKey = key;
    await Promise.all(
      stale.map((s) =>
        this.opts
          .daily(s, days)
          .then((bars) => this.closes.set(s, { at: Date.now(), days, bars }))
          .catch(() => {}),
      ),
    );
    if (key !== this.historyKey) {
      return;
    }
    const closes = new Map(symbols.map((s) => [s, this.closes.get(s)?.bars ?? []]));
    this.chart.set(history(trades, closes, now), this.range);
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

  // The price an empty field stands for: the current one for a trade today, that day's close for an earlier day.
  private defaultPrice(symbol: string): number | undefined {
    const day = this.date.value;
    if (!day || day === dateInput(Date.now())) {
      return this.quote(symbol)?.price;
    }
    return this.closeOn(symbol, day);
  }

  // The close on a day, or the last one before it (a weekend or holiday); fetched when not yet held.
  private closeOn(symbol: string, day: string): number | undefined {
    const [y, m, d] = day.split('-').map(Number);
    const target = Date.UTC(y, m - 1, d) / DAY;
    const days = Math.min(MAX_DAYS, Math.ceil(Date.now() / DAY - target) + 7);
    const held = this.closes.get(symbol);
    if (!held || held.days < days) {
      if (!this.loadingCloses.has(symbol)) {
        this.loadingCloses.add(symbol);
        void this.opts
          .daily(symbol, days)
          .then((bars) => this.closes.set(symbol, { at: Date.now(), days, bars }))
          .catch(() => {})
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

  // The trade typed in, with an empty price taken as the default one. A field that isn't a number gives no trade,
  // rather than another price standing in for it.
  private entered(symbol: string): { qty: number; price: number; time: number } | null {
    const qty = parseDecimal(this.field('qty').value);
    const typed = this.field('price').value.trim();
    const at = typed === '' ? this.defaultPrice(symbol) : parseDecimal(typed);
    const time = this.enteredTime();
    if (!(qty > 0) || at === undefined || !(at >= 0) || !Number.isFinite(at) || time === null) {
      return null;
    }
    return { qty, price: at, time };
  }

  private renderForm() {
    const symbol = this.symbol;
    const ticker = tickerOf(symbol);
    const last = this.quote(symbol)?.price;
    const trades = this.opts.trades();
    const held = this.held(symbol, holdingsOf(trades));
    const input = this.field('symbol');
    if (document.activeElement !== input) {
      input.value = ticker;
    }
    this.root.querySelector('.pt-last')!.textContent = last === undefined ? '' : price(last);
    const fallback = this.defaultPrice(symbol);
    this.field('price').placeholder = fallback === undefined ? '' : String(fallback);
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-side]')) {
      const on = b.dataset.side === this.side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    const trade = this.entered(symbol);
    const selling = this.side === 'sell';
    const available = trade ? heldBefore(trades, symbol, trade.time, this.editing?.id) : (held?.qty ?? 0);
    const tooMany = !!trade && selling && trade.qty > available;
    this.root.querySelector('.pt-cost')!.textContent = this.note(symbol, held, trade, tooMany, available);
    const submit = this.root.querySelector<HTMLButtonElement>('.pt-submit')!;
    submit.textContent = this.editing
      ? 'Save trade'
      : `Record ${selling ? 'sale' : 'purchase'}${trade ? ` of ${qtyText(trade.qty)} ${ticker}` : ''}`;
    submit.classList.toggle('sell', selling);
    submit.disabled = !trade || tooMany;
    this.root.querySelector<HTMLElement>('[data-act=cancel]')!.hidden = !this.editing;
    this.root.querySelector<HTMLElement>('[data-act=chart]')!.hidden = !!this.editing || symbol === this.opts.symbol();
    const remove = this.root.querySelector<HTMLElement>('[data-act=remove]')!;
    const asking = this.confirming?.what === symbol;
    remove.hidden = !!this.editing || !trades.some((t) => t.symbol === symbol);
    remove.textContent = asking ? `Remove every ${ticker} trade?` : 'Remove';
    remove.classList.toggle('danger', asking);
  }

  private note(symbol: string, held: Holding | undefined, trade: { qty: number; price: number; time: number } | null, tooMany: boolean, available: number) {
    const holding = held ? `You hold ${qtyText(held.qty)} @ ${price(held.cost)}.` : 'Not in your portfolio yet.';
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
    if (tooMany) {
      return `You held ${qtyText(available)} then, so you can’t sell more than that.`;
    }
    if (this.side === 'sell') {
      const cost = held?.cost ?? trade.price;
      return `Proceeds ${money(trade.qty * trade.price)} · ${signedMoney(trade.qty * (trade.price - cost))} on cost`;
    }
    const after = holdingsOf([
      ...(held ? [{ id: 'held', symbol, side: 'buy' as const, qty: held.qty, price: held.cost, time: 0 }] : []),
      { id: 'new', symbol, side: 'buy', qty: trade.qty, price: trade.price, time: 1 },
    ])[0];
    return `Cost ${money(trade.qty * trade.price)} · then ${qtyText(after.qty)} @ ${price(after.cost)}`;
  }

  private record() {
    const symbol = this.symbol;
    const trade = this.entered(symbol);
    if (!trade) {
      return;
    }
    const id = this.editing?.id ?? newTradeId();
    this.opts.save(putTrade(this.opts.trades(), { id, symbol, side: this.side, ...trade }));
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

  // Leaving the field without picking keeps the symbol it had.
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
    const range = target.closest<HTMLElement>('[data-range]')?.dataset.range as Range | undefined;
    if (range) {
      this.range = range;
      write(RANGE_KEY, range);
      this.update();
      return;
    }
    const side = target.closest<HTMLElement>('[data-side]')?.dataset.side as Trade['side'] | undefined;
    if (side) {
      this.side = side;
      this.renderForm();
      return;
    }
    const del = target.closest<HTMLElement>('[data-delete]')?.dataset.delete;
    if (del) {
      if (this.confirming?.what !== del) {
        this.ask(del);
        return;
      }
      this.cancelConfirm();
      this.opts.save(removeTrade(this.opts.trades(), del));
      if (this.editing?.id === del) {
        this.edit(this.target);
      }
      return;
    }
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'remove' && this.confirming?.what !== this.symbol) {
      this.ask(this.symbol);
      return;
    }
    if (act === 'remove') {
      this.cancelConfirm();
      this.opts.save(removeSymbol(this.opts.trades(), this.symbol));
      this.edit(this.target);
      return;
    }
    this.cancelConfirm();
    if (act === 'cancel') {
      this.edit(this.target);
    } else if (act === 'chart') {
      this.opts.onSelect(this.symbol);
    } else {
      const tradeRow = target.closest<HTMLElement>('li[data-trade]')?.dataset.trade;
      const trade = tradeRow && this.opts.trades().find((t) => t.id === tradeRow);
      if (trade) {
        this.edit(trade.symbol, trade);
        this.form.scrollIntoView({ block: 'nearest' });
        return;
      }
      const row = target.closest<HTMLElement>('li[data-symbol]');
      if (row?.dataset.symbol) {
        this.edit(row.dataset.symbol);
        this.form.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}
