import { formatPrice, formatVolume, pricePrecision, stepPrecision } from '../chart/format';
import type { TimeZone } from '../chart/timeZone';
import type { AppFeed, LiveTrade, OrderBook } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { bookTick, fillLadder, isLarge, newLadder, stepOf, Tape, TAPE_MINIMUMS, type LadderSide } from './orderFlow';

export interface FlowPanelOptions {
  symbol(): string;
  zone(): TimeZone;
  // Whether the panel is on screen; it streams nothing otherwise.
  shown(): boolean;
  feed: Pick<AppFeed, 'trades' | 'orderBook' | 'sourceNote'>;
}

const LADDER_ROWS = 10;
const SHORT_LADDER_ROWS = 5;
const TAPE_ROWS = 60;
const BOOK_MS = 250;
const STEP_MULTIPLES = [1, 10, 100, 1000];
const MINIMUM_LABELS = ['All', '$1k', '$10k', '$100k'];
const BAR_STEPS = 200;
const TRADE_CLASSES = ['fl-trade', 'fl-trade up', 'fl-trade down', 'fl-trade up fl-large', 'fl-trade down fl-large'];

interface LadderRow {
  el: HTMLElement;
  bar: HTMLElement;
  price: Text;
  size: Text;
  shownPrice: number;
  shownSize: number;
  shownBar: number;
}

interface TradeRow {
  el: HTMLElement;
  time: Text;
  price: Text;
  size: Text;
  slot: number;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
const oneOf = (choices: number[], value: number | null) => (value !== null && choices.includes(value) ? value : choices[0]);

function cell(parent: HTMLElement, className = '') {
  const span = document.createElement('span');
  span.className = className;
  const text = document.createTextNode('');
  span.append(text);
  parent.append(span);
  return text;
}

function ladderRow(parent: HTMLElement, tone: string): LadderRow {
  const el = document.createElement('div');
  el.className = `fl-row ${tone}`;
  const bar = document.createElement('i');
  el.append(bar);
  parent.append(el);
  return { el, bar, price: cell(el), size: cell(el, 'fl-size'), shownPrice: NaN, shownSize: NaN, shownBar: 0 };
}

export class FlowPanel {
  private readonly live: HTMLElement;
  private readonly note: HTMLElement;
  private readonly stepSelect: HTMLSelectElement;
  private readonly lastEl: HTMLElement;
  private readonly lastText: Text;
  private readonly spreadText: Text;
  private readonly askRows: LadderRow[] = [];
  private readonly bidRows: LadderRow[] = [];
  private readonly tradeRows: TradeRow[] = [];
  private readonly tape: Tape;
  private readonly timeText: string[] = new Array<string>(TAPE_ROWS).fill('');
  private readonly priceText: string[] = new Array<string>(TAPE_ROWS).fill('');
  private readonly sizeText: string[] = new Array<string>(TAPE_ROWS).fill('');
  private readonly unformatted = new Uint8Array(TAPE_ROWS);
  private readonly short = matchMedia('(max-height: 760px)');
  private ladder = newLadder(LADDER_ROWS);
  private multiple: number;
  private tick = 0;
  private book: OrderBook | null = null;
  private last = NaN;
  private lastBuy = true;
  private shownLast = NaN;
  private shownLastBuy = true;
  private shownSpread = NaN;
  private visibleTrades = 0;
  private zone: TimeZone;
  private second = NaN;
  private clock = '';
  private key = '';
  private stop = () => {};
  private frame = 0;
  private bookChanged = false;
  private tapeChanged = false;

  constructor(root: HTMLElement, private readonly opts: FlowPanelOptions) {
    this.zone = opts.zone();
    this.multiple = oneOf(STEP_MULTIPLES, read<number>(KEYS.flowStep));
    this.tape = new Tape(TAPE_ROWS, oneOf(TAPE_MINIMUMS, read<number>(KEYS.flowMinimum)));
    root.innerHTML =
      '<div class="fl-live"><div class="fl-controls">' +
      '<label>Step <select class="fl-step" title="The price step each ladder row covers"></select></label>' +
      '<label>Trades <select class="fl-minimum" title="The smallest trade the tape shows, in dollars">' +
      TAPE_MINIMUMS.map((m, i) => `<option value="${m}">${MINIMUM_LABELS[i]}</option>`).join('') +
      '</select></label></div>' +
      '<div class="fl-head"><span>Price</span><span>Size</span></div>' +
      '<div class="fl-ladder"><div class="fl-asks"></div>' +
      '<div class="fl-mid"><span class="fl-last"></span><span class="fl-spread"></span></div>' +
      '<div class="fl-bids"></div></div>' +
      '<div class="fl-head fl-trade"><span>Time</span><span>Price</span><span>Size</span></div>' +
      '<div class="fl-tape"></div></div>' +
      '<p class="if-note" hidden>Order flow needs every trade and the order book, which only crypto pairs on Binance have here.</p>';
    this.live = root.querySelector('.fl-live')!;
    this.note = root.querySelector('.if-note')!;
    this.lastEl = root.querySelector('.fl-last')!;
    this.lastText = this.lastEl.appendChild(document.createTextNode(''));
    this.spreadText = root.querySelector('.fl-spread')!.appendChild(document.createTextNode(''));
    const asks = root.querySelector<HTMLElement>('.fl-asks')!;
    const bids = root.querySelector<HTMLElement>('.fl-bids')!;
    for (let i = 0; i < LADDER_ROWS; i++) {
      this.askRows.push(ladderRow(asks, 'down'));
      this.bidRows.push(ladderRow(bids, 'up'));
    }
    // Asks read downwards to the spread, so the first row made is the farthest one.
    this.askRows.reverse();
    const tapeEl = root.querySelector<HTMLElement>('.fl-tape')!;
    for (let i = 0; i < TAPE_ROWS; i++) {
      const el = document.createElement('div');
      el.className = TRADE_CLASSES[0];
      tapeEl.append(el);
      this.tradeRows.push({ el, time: cell(el), price: cell(el), size: cell(el), slot: -1 });
    }
    new ResizeObserver(() => {
      const rowHeight = this.tradeRows[0].el.offsetHeight;
      this.visibleTrades = rowHeight ? Math.min(TAPE_ROWS, Math.ceil(tapeEl.clientHeight / rowHeight)) : 0;
      this.tapeChanged = true;
      this.schedule();
    }).observe(tapeEl);

    this.stepSelect = root.querySelector('.fl-step')!;
    this.stepSelect.innerHTML = STEP_MULTIPLES.map((m) => `<option value="${m}"></option>`).join('');
    this.stepSelect.value = String(this.multiple);
    this.labelSteps();
    this.stepSelect.addEventListener('change', () => {
      this.multiple = Number(this.stepSelect.value);
      write(KEYS.flowStep, this.multiple);
      this.repaintLadder();
    });
    const minimum = root.querySelector<HTMLSelectElement>('.fl-minimum')!;
    minimum.value = String(this.tape.minimum);
    minimum.addEventListener('change', () => {
      this.tape.setMinimum(Number(minimum.value));
      write(KEYS.flowMinimum, this.tape.minimum);
      this.reformatTape();
    });
    this.short.addEventListener('change', () => this.fitLadder());
    this.fitLadder();
  }

  // Follows the active chart and whether the panel is on screen; cheap to call whenever either may have changed.
  update() {
    const symbol = this.opts.shown() ? this.opts.symbol() : '';
    const backup = symbol ? (this.opts.feed.sourceNote?.(symbol) ?? null) : null;
    const key = symbol && `${symbol}|${backup ?? ''}`;
    if (key === this.key) {
      return;
    }
    this.key = key;
    this.stop();
    this.stop = () => {};
    if (!symbol) {
      return;
    }
    this.tape.clear();
    this.tick = 0;
    this.book = null;
    this.last = NaN;
    this.ladder.bids.rows = 0;
    this.ladder.asks.rows = 0;
    this.ladder.spread = NaN;
    this.labelSteps();
    const stopTrades = backup === null ? this.opts.feed.trades(symbol, this.onTrade) : null;
    const stopBook = stopTrades && this.opts.feed.orderBook(symbol, this.onBook, BOOK_MS);
    this.live.hidden = !stopBook;
    this.note.hidden = !!stopBook;
    if (stopTrades && stopBook) {
      this.stop = () => {
        stopTrades();
        stopBook();
      };
    } else {
      stopTrades?.();
    }
    this.bookChanged = true;
    this.tapeChanged = true;
    this.schedule();
  }

  private readonly onTrade = (trade: LiveTrade) => {
    this.last = trade.price;
    this.lastBuy = trade.buy;
    const slot = this.tape.push(trade);
    if (slot >= 0) {
      this.unformatted[slot] = 1;
      this.tapeChanged = true;
    }
    this.schedule();
  };

  private readonly onBook = (book: OrderBook) => {
    this.book = book;
    if (!this.tick) {
      this.tick = bookTick(book);
      if (this.tick) {
        this.labelSteps();
        this.reformatTape();
        this.repaintLadder();
      }
    }
    this.bookChanged = true;
    this.schedule();
  };

  private schedule() {
    this.frame ||= requestAnimationFrame(this.paint);
  }

  private readonly paint = () => {
    this.frame = 0;
    if (this.bookChanged) {
      this.bookChanged = false;
      this.paintLadder();
    }
    if (this.tapeChanged) {
      this.tapeChanged = false;
      this.paintTape();
    }
    if (!Object.is(this.last, this.shownLast)) {
      this.shownLast = this.last;
      this.lastText.data = Number.isNaN(this.last) ? '' : formatPrice(this.last, this.pricePrecision(this.last));
    }
    if (this.lastBuy !== this.shownLastBuy) {
      this.shownLastBuy = this.lastBuy;
      this.lastEl.className = this.lastBuy ? 'fl-last up' : 'fl-last down';
    }
  };

  private pricePrecision(price: number) {
    return this.tick ? stepPrecision(this.tick) : pricePrecision(price);
  }

  private paintLadder() {
    const step = this.tick ? stepOf(this.tick, this.multiple) : 0;
    if (this.book && step) {
      fillLadder(this.ladder, this.book, step);
    }
    const precision = step ? stepPrecision(step) : 2;
    this.paintSide(this.askRows, this.ladder.asks, precision);
    this.paintSide(this.bidRows, this.ladder.bids, precision);
    const spread = this.ladder.spread;
    if (!Object.is(spread, this.shownSpread)) {
      this.shownSpread = spread;
      this.spreadText.data = Number.isNaN(spread) ? '' : `Spread ${formatPrice(spread, stepPrecision(this.tick))}`;
    }
  }

  private paintSide(rows: LadderRow[], side: LadderSide, precision: number) {
    const largest = this.ladder.largest;
    for (let i = 0; i < side.price.length; i++) {
      const row = rows[i];
      const filled = i < side.rows;
      const price = filled ? side.price[i] : -1;
      const size = filled ? side.size[i] : -1;
      if (price !== row.shownPrice) {
        row.shownPrice = price;
        row.price.data = filled ? formatPrice(price, precision) : '';
      }
      if (size !== row.shownSize) {
        row.shownSize = size;
        row.size.data = filled ? formatVolume(size) : '';
      }
      const bar = filled && largest > 0 ? Math.round((size / largest) * BAR_STEPS) : 0;
      if (bar !== row.shownBar) {
        row.shownBar = bar;
        row.bar.style.transform = `scaleX(${bar / BAR_STEPS})`;
      }
    }
  }

  private paintTape() {
    const zone = this.opts.zone();
    if (zone !== this.zone) {
      this.zone = zone;
      this.second = NaN;
      this.unformatted.fill(1);
    }
    const { tape } = this;
    for (let i = 0; i < this.visibleTrades; i++) {
      const row = this.tradeRows[i];
      if (i >= tape.size) {
        if (row.slot !== -1) {
          row.slot = -1;
          row.el.className = TRADE_CLASSES[0];
          row.time.data = row.price.data = row.size.data = '';
        }
        continue;
      }
      const slot = tape.slot(i);
      const price = tape.price[slot];
      const quantity = tape.quantity[slot];
      if (this.unformatted[slot]) {
        this.unformatted[slot] = 0;
        this.timeText[slot] = this.timeOf(tape.time[slot]);
        this.priceText[slot] = formatPrice(price, this.pricePrecision(price));
        this.sizeText[slot] = formatVolume(quantity);
      } else if (row.slot === slot) {
        continue;
      }
      row.slot = slot;
      row.el.className = TRADE_CLASSES[(tape.buy[slot] ? 1 : 2) + (isLarge(price * quantity, tape.minimum) ? 2 : 0)];
      row.time.data = this.timeText[slot];
      row.price.data = this.priceText[slot];
      row.size.data = this.sizeText[slot];
    }
  }

  // Many trades share a second, so its text is built once.
  private timeOf(t: number) {
    const second = Math.floor((t + this.zone.offset(t)) / 1000);
    if (second !== this.second) {
      this.second = second;
      const ofDay = ((second % 86_400) + 86_400) % 86_400;
      this.clock = `${pad(Math.floor(ofDay / 3600))}:${pad(Math.floor(ofDay / 60) % 60)}:${pad(ofDay % 60)}`;
    }
    return this.clock;
  }

  private reformatTape() {
    this.unformatted.fill(1);
    this.tapeChanged = true;
    this.schedule();
  }

  private labelSteps() {
    for (const option of this.stepSelect.options) {
      const multiple = Number(option.value);
      const step = stepOf(this.tick, multiple);
      option.textContent = this.tick ? formatPrice(step, stepPrecision(step)) : `${multiple}×`;
    }
  }

  // A short window shows fewer ladder rows, leaving room for the tape.
  private fitLadder() {
    const depth = this.short.matches ? SHORT_LADDER_ROWS : LADDER_ROWS;
    this.ladder = newLadder(depth);
    for (let i = 0; i < LADDER_ROWS; i++) {
      this.askRows[i].el.hidden = this.bidRows[i].el.hidden = i >= depth;
    }
    this.repaintLadder();
  }

  // A new step writes the same price with other decimals, so what each row shows is forgotten.
  private repaintLadder() {
    for (let i = 0; i < LADDER_ROWS; i++) {
      this.askRows[i].shownPrice = this.bidRows[i].shownPrice = NaN;
    }
    this.shownSpread = NaN;
    this.bookChanged = true;
    this.schedule();
  }
}
