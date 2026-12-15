import { openProfit, positionOf, type PaperOrder, type Side } from '../../shared/paper';
import { formatPrice, formatVolume, pricePrecision, stepPrecision } from '../chart/format';
import { parseSymbol, tickerOf } from '../data/symbols';
import type { LiveBook, OrderBook } from '../data/types';
import type { PaperClient } from '../paperClient';
import { showContextMenu } from './contextMenu';
import { setText } from './dom';
import './ladder.css';
import { askLevel, bidLevel, fillRows, midOf, priceAt, startingStep, stepsFor, tickOf, type LadderRows } from './ladderLevels';
import { qtyText, signedMoney, tone } from './money';

export interface LadderOptions {
  client: PaperClient;
  symbol(): string;
  chartPrice(): number | undefined;
  book(symbol: string, onBook: (book: OrderBook) => void, live: LiveBook): (() => void) | null;
}

type Resting = 'limit' | 'stop';

interface RowElements {
  buys: HTMLElement;
  bid: HTMLElement;
  price: HTMLElement;
  ask: HTMLElement;
  sells: HTMLElement;
}

const RECENTER_MS = 5000;
const WHEEL_ROWS = 3;
const DRAG_PX = 6;
const CLICK_AFTER_DRAG_MS = 400;

const ROW =
  '<div class="ld-row"><span class="ld-orders" data-side="buy"></span><span class="ld-bid" data-side="buy"></span><span class="ld-price"></span>' +
  '<span class="ld-ask" data-side="sell"></span><span class="ld-orders" data-side="sell"></span></div>';

export class Ladder {
  private readonly root: HTMLElement;
  private readonly opts: LadderOptions;
  private readonly rowsEl: HTMLElement;
  private readonly stepEl: HTMLSelectElement;
  private readonly qtyEl: HTMLInputElement;
  private readonly chosenSteps = new Map<string, number>();
  private rows: RowElements[] = [];
  private sizes: LadderRows = { bids: new Float64Array(0), asks: new Float64Array(0) };
  private visible = false;
  private symbol = '';
  private qtySymbol = '';
  private stop: (() => void) | null = null;
  private book: OrderBook | null = null;
  private stale = false;
  private step = 0;
  private top: number | null = null;
  private resting: Resting = 'limit';
  private hovering = false;
  private touched = 0;
  private frame = 0;
  private draggedAt = 0;
  private drag: { id: number; y: number; top: number; moved: boolean } | null = null;

  constructor(root: HTMLElement, opts: LadderOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="ld-bar"><strong></strong>
        <select aria-label="Price step" title="Price step"></select>
        <button type="button" class="btn" data-act="center" title="Center on the last price">Center</button></div>
      <p class="ld-note" role="status"></p>
      <div class="ld-rows" role="group" aria-label="Order book. Click a bid to buy at that price or an ask to sell."></div>
      <div class="ld-trade">
        <div class="ld-position"><span></span><span></span></div>
        <div class="ld-ticket">
          <label>Quantity<input type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <button type="button" class="btn" data-resting="limit" title="Clicking a price places a limit order">Limit</button>
          <button type="button" class="btn" data-resting="stop" title="Clicking a price places a stop order, as Ctrl+click or ⌘+click does">Stop</button>
        </div>
        <div class="ld-actions">
          <button type="button" class="btn" data-market="buy">Buy market</button>
          <button type="button" class="btn" data-market="sell">Sell market</button>
          <button type="button" class="btn" data-act="flatten" title="Close the position at the market">Flatten</button>
          <button type="button" class="btn" data-act="cancel-all" title="Cancel every order on this symbol">Cancel all</button>
        </div>
        <p class="ld-note" role="alert" hidden></p>
      </div>`;
    this.rowsEl = root.querySelector('.ld-rows')!;
    this.stepEl = root.querySelector('select')!;
    this.qtyEl = root.querySelector('input')!;
    this.stepEl.addEventListener('change', () => {
      this.chosenSteps.set(this.symbol, Number(this.stepEl.value));
      this.useStep(Number(this.stepEl.value));
    });
    root.addEventListener('click', (e) => this.onClick(e));
    this.rowsEl.addEventListener('contextmenu', (e) => this.onMenu(e));
    this.rowsEl.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.rowsEl.addEventListener('pointerenter', (e) => (this.hovering = e.pointerType === 'mouse'));
    this.rowsEl.addEventListener('pointerleave', () => (this.hovering = false));
    this.rowsEl.addEventListener('pointerdown', (e) => this.onDown(e));
    this.rowsEl.addEventListener('pointermove', (e) => this.onMove(e));
    this.rowsEl.addEventListener('pointerup', () => this.onUp());
    this.rowsEl.addEventListener('pointercancel', () => this.onUp());
    new ResizeObserver(() => this.update()).observe(this.rowsEl);
    new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.follow();
      this.update();
    }).observe(root);
  }

  update() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (this.visible) {
        this.follow();
        this.render();
      }
    });
  }

  // Only a ladder on screen keeps its stream open.
  private follow() {
    const symbol = this.visible ? this.opts.symbol() : '';
    if (symbol === this.symbol) {
      return;
    }
    this.stop?.();
    this.symbol = symbol;
    this.book = null;
    this.stale = false;
    this.top = null;
    this.step = 0;
    this.error(null);
    if (symbol && symbol !== this.qtySymbol) {
      this.qtySymbol = symbol;
      this.qtyEl.value = '';
    }
    this.stop = symbol
      ? this.opts.book(
          symbol,
          (book) => {
            this.book = book;
            this.stale = false;
            this.update();
          },
          {
            onLost: () => {
              this.stale = true;
              this.update();
            },
          },
        )
      : null;
  }

  private note() {
    if (!this.stop) {
      return parseSymbol(this.symbol).market === 'us'
        ? 'There is no price ladder for US stocks. Alpaca’s free feed has only the best bid and ask, not the sizes waiting at every other price. Open a crypto pair to use the ladder.'
        : 'No order book is available for this symbol. The ladder works on Binance’s pairs and perpetuals.';
    }
    if (this.stale) {
      return 'Binance’s order book isn’t answering. Reconnecting…';
    }
    return this.book ? null : 'Loading the order book…';
  }

  private lastPrice() {
    return (this.opts.symbol() === this.symbol ? this.opts.chartPrice() : undefined) ?? (this.book ? midOf(this.book) : undefined);
  }

  private render() {
    const note = this.note();
    const noteEl = this.root.querySelector<HTMLElement>('[role=status]')!;
    noteEl.hidden = !note;
    setText(noteEl, note ?? '');
    setText(this.root.querySelector('strong')!, tickerOf(this.symbol));
    this.rowsEl.hidden = !this.book;
    this.rowsEl.classList.toggle('stale', this.stale);
    this.root.querySelector<HTMLElement>('.ld-bar')!.hidden = !this.stop;
    const last = this.lastPrice();
    this.renderTrade(last);
    if (!this.book || last === undefined) {
      return;
    }
    if (!this.step) {
      const steps = stepsFor(tickOf(this.book), last);
      this.stepEl.replaceChildren(...steps.map((s) => new Option(formatPrice(s, stepPrecision(s)), String(s))));
      this.useStep(this.chosenSteps.get(this.symbol) ?? startingStep(steps, last));
    }
    this.fitRows();
    this.keepCentered(last);
    this.renderRows(this.book, last);
  }

  private useStep(step: number) {
    this.step = step;
    this.stepEl.value = String(step);
    this.top = null;
    this.update();
  }

  private fitRows() {
    const height = this.rows.length ? this.rows[0].price.offsetHeight : 20;
    const count = Math.max(1, Math.floor(this.rowsEl.clientHeight / height));
    if (count === this.rows.length) {
      return;
    }
    if (this.top !== null) {
      this.top += Math.round((count - this.rows.length) / 2);
    }
    this.rowsEl.innerHTML = ROW.repeat(count);
    this.rows = [...this.rowsEl.children].map((row) => {
      const [buys, bid, price, ask, sells] = row.children as unknown as HTMLElement[];
      return { buys, bid, price, ask, sells };
    });
    this.sizes = { bids: new Float64Array(count), asks: new Float64Array(count) };
  }

  // Prices hold still so a click lands where it was aimed; the ladder follows only once the price has left it.
  private keepCentered(last: number) {
    const level = Math.round(last / this.step);
    const seen = this.top !== null && level <= this.top && level > this.top - this.rows.length;
    if (seen || this.hovering || this.drag) {
      this.touched = Date.now();
    }
    if (this.top === null || Date.now() - this.touched > RECENTER_MS) {
      this.top = level + Math.floor(this.rows.length / 2);
    }
  }

  private ordersHere() {
    return this.opts.client.account?.orders.filter((o) => o.symbol === this.symbol) ?? [];
  }

  private renderRows(book: OrderBook, last: number) {
    const { rows, sizes, step } = this;
    const top = this.top!;
    fillRows(sizes, book, step, top);
    let most = 0;
    for (let i = 0; i < rows.length; i++) {
      most = Math.max(most, sizes.bids[i] || 0, sizes.asks[i] || 0);
    }
    const account = this.opts.client.account;
    const position = account ? positionOf(account, this.symbol) : undefined;
    const lastRow = top - Math.round(last / step);
    const entryRow = position ? top - Math.round(position.avgPrice / step) : -1;
    const digits = stepPrecision(step);
    const resting = new Map<string, PaperOrder[]>();
    for (const o of this.ordersHere()) {
      if (o.price !== undefined) {
        const key = `${o.side}${top - (o.side === 'buy' ? bidLevel : askLevel)(o.price, step)}`;
        resting.set(key, [...(resting.get(key) ?? []), o]);
      }
    }
    rows.forEach((row, i) => {
      setText(row.price, formatPrice(priceAt(top - i, step), digits));
      row.price.classList.toggle('last', i === lastRow);
      row.price.classList.toggle('entry', i === entryRow);
      this.renderSize(row.bid, sizes.bids[i], most);
      this.renderSize(row.ask, sizes.asks[i], most);
      this.renderOrders(row.buys, resting.get(`buy${i}`));
      this.renderOrders(row.sells, resting.get(`sell${i}`));
    });
  }

  private renderSize(el: HTMLElement, size: number, most: number) {
    const text = Number.isNaN(size) ? '·' : size ? formatVolume(size) : '';
    if (el.textContent !== text) {
      el.textContent = text;
      el.title = Number.isNaN(size) ? 'Binance’s snapshot doesn’t reach this price' : '';
    }
    const width = `${size ? Math.round((size / most) * 100) : 0}% 100%`;
    if (el.style.backgroundSize !== width) {
      el.style.backgroundSize = width;
    }
  }

  private renderOrders(el: HTMLElement, orders: PaperOrder[] | undefined) {
    const key = orders?.map((o) => `${o.id}:${o.qty}`).join() ?? '';
    if ((el.dataset.ids ?? '') === key) {
      return;
    }
    el.dataset.ids = key;
    el.replaceChildren();
    if (!orders) {
      return;
    }
    const chip = document.createElement('button');
    const names = orders.map((o) => `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type === 'trailing' ? 'trailing stop' : o.type} ${qtyText(o.qty)} @ ${o.price}`);
    chip.type = 'button';
    chip.className = `ld-chip${orders.some((o) => o.type !== 'limit') ? ' stop' : ''}`;
    chip.textContent = `× ${qtyText(orders.reduce((sum, o) => sum + o.qty, 0))}`;
    chip.title = `${names.join('\n')}\nClick to cancel`;
    chip.setAttribute('aria-label', `Cancel ${names.join(', ')}`);
    chip.dataset.cancel = orders.map((o) => o.id).join();
    el.append(chip);
  }

  private renderTrade(last: number | undefined) {
    const account = this.opts.client.account;
    this.root.querySelector<HTMLElement>('.ld-trade')!.hidden = !account || !this.stop;
    if (!account) {
      return;
    }
    const position = positionOf(account, this.symbol);
    const [held, profit] = this.root.querySelectorAll<HTMLElement>('.ld-position span');
    const pl = position && last !== undefined ? openProfit(position, last) : NaN;
    setText(held, position ? `${position.qty > 0 ? 'Long' : 'Short'} ${qtyText(position.qty)} @ ${formatPrice(position.avgPrice, pricePrecision(position.avgPrice))}` : 'No position');
    held.className = position ? (position.qty > 0 ? 'up' : 'down') : '';
    setText(profit, position ? signedMoney(pl) : '');
    profit.className = tone(pl);
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-resting]')) {
      b.setAttribute('aria-pressed', String(b.dataset.resting === this.resting));
    }
    this.root.querySelector<HTMLButtonElement>('[data-act=flatten]')!.disabled = !position;
    this.root.querySelector<HTMLButtonElement>('[data-act=cancel-all]')!.disabled = this.ordersHere().length === 0;
  }

  private error(message: string | null) {
    const el = this.root.querySelector<HTMLElement>('[role=alert]')!;
    el.hidden = !message;
    el.textContent = message ?? '';
  }

  private async run(action: () => Promise<unknown>) {
    this.error(null);
    try {
      await action();
    } catch (e) {
      this.error(e instanceof Error ? e.message : String(e));
    }
  }

  private place(side: Side, type: 'market' | Resting, price?: number) {
    const qty = Number(this.qtyEl.value);
    if (!(qty > 0)) {
      this.error('Enter a quantity first.');
      this.qtyEl.focus();
      return;
    }
    void this.run(() => this.opts.client.place({ symbol: this.symbol, side, type, qty, ...(price === undefined ? {} : { price }) }, this.lastPrice()));
  }

  private cancel(ids: string[]) {
    void this.run(() => Promise.all(ids.map((id) => this.opts.client.cancel(id))));
  }

  private levelOf(target: HTMLElement) {
    const side = target.closest<HTMLElement>('[data-side]')?.dataset.side as Side | undefined;
    const row = target.closest('.ld-row');
    if (!side || !row || this.top === null || !this.opts.client.account) {
      return null;
    }
    return { side, price: priceAt(this.top - [...this.rowsEl.children].indexOf(row), this.step) };
  }

  private onClick(e: MouseEvent) {
    if (Date.now() - this.draggedAt < CLICK_AFTER_DRAG_MS) {
      return;
    }
    const target = e.target as HTMLElement;
    const { cancel } = target.closest<HTMLElement>('[data-cancel]')?.dataset ?? {};
    if (cancel) {
      return this.cancel(cancel.split(','));
    }
    const button = target.closest<HTMLElement>('button')?.dataset ?? {};
    if (button.market) {
      return this.place(button.market as Side, 'market');
    }
    if (button.resting) {
      this.resting = button.resting as Resting;
      return this.update();
    }
    if (button.act === 'center') {
      this.top = null;
      return this.update();
    }
    if (button.act === 'flatten') {
      return void this.run(() => this.opts.client.close(this.symbol, this.lastPrice()));
    }
    if (button.act === 'cancel-all') {
      return this.cancel(this.ordersHere().map((o) => o.id));
    }
    const level = this.levelOf(target);
    if (level) {
      this.place(level.side, e.ctrlKey || e.metaKey ? 'stop' : this.resting, level.price);
    }
  }

  private onMenu(e: MouseEvent) {
    e.preventDefault();
    const level = this.levelOf(e.target as HTMLElement);
    if (!level) {
      return;
    }
    const verb = level.side === 'buy' ? 'Buy' : 'Sell';
    const at = formatPrice(level.price, stepPrecision(this.step));
    showContextMenu(e.clientX, e.clientY, [
      { label: `${verb} limit at ${at}`, action: () => this.place(level.side, 'limit', level.price) },
      { label: `${verb} stop at ${at}`, action: () => this.place(level.side, 'stop', level.price) },
      { label: `${verb} at the market`, action: () => this.place(level.side, 'market') },
    ]);
  }

  private scrollTo(top: number) {
    this.top = top;
    this.touched = Date.now();
    this.update();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    if (this.top !== null && e.deltaY) {
      this.scrollTo(this.top - Math.sign(e.deltaY) * WHEEL_ROWS);
    }
  }

  private onDown(e: PointerEvent) {
    this.drag = e.pointerType === 'mouse' || this.top === null ? null : { id: e.pointerId, y: e.clientY, top: this.top, moved: false };
  }

  private onUp() {
    if (this.drag?.moved) {
      this.draggedAt = Date.now();
    }
    this.drag = null;
  }

  private onMove(e: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) {
      return;
    }
    const dy = e.clientY - drag.y;
    drag.moved ||= Math.abs(dy) > DRAG_PX;
    if (drag.moved) {
      this.scrollTo(drag.top + Math.round(dy / this.rows[0].price.offsetHeight));
    }
  }
}
