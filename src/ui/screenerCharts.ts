import { formatPrice, pricePrecision } from '../chart/format';
import { intervalLabel, isInterval, type Interval } from '../data/intervals';
import type { ScreenerRow } from '../data/screener';
import { feedErrorKind, type Candle } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';

type Style = 'candles' | 'bars' | 'line';

export interface ChartGridOptions {
  candles(symbol: string, interval: Interval, limit: number): Promise<Candle[]>;
  // Bars the screener's rules have already read.
  known(symbol: string, interval: Interval): Candle[] | null;
  onSelect(symbol: string): void;
}

// Those US stocks' bars come in for many symbols at once.
const INTERVALS: Interval[] = ['5m', '1h', '4h', '1d', '1w', '1M'];
const STYLES: [Style, string][] = [
  ['candles', 'Candles'],
  ['bars', 'Bars'],
  ['line', 'Line'],
];
const BARS = 90;
const REORDER_MS = 2000;
const RETRY_MS = 5000;

interface Card {
  el: HTMLButtonElement;
  price: HTMLElement;
  pct: HTMLElement;
  canvas: HTMLCanvasElement;
  candles: Candle[] | null;
  seen: boolean;
  asked: string;
}

export class ScreenerCharts {
  private readonly dialog: HTMLDialogElement;
  private readonly grid: HTMLElement;
  private readonly note: HTMLElement;
  private readonly cards = new Map<string, Card>();
  private rows: ScreenerRow[] = [];
  private interval: Interval;
  private style: Style;
  private orderedAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly watcher: IntersectionObserver;

  constructor(private readonly opts: ChartGridOptions) {
    const saved = read<{ interval?: unknown; style?: unknown }>(KEYS.screenerCharts);
    this.interval = isInterval(saved?.interval) && INTERVALS.includes(saved.interval) ? saved.interval : '1d';
    this.style = STYLES.find(([s]) => s === saved?.style)?.[0] ?? 'candles';
    this.dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog heatmap-dialog' });
    this.dialog.setAttribute('aria-labelledby', 'sc-charts-title');
    const options = (list: (readonly [string, string])[], on: string) =>
      list.map(([v, label]) => `<option value="${v}"${v === on ? ' selected' : ''}>${label}</option>`).join('');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="sc-charts-title">Screener charts</h3><div class="sc-charts"></div>' +
      `<footer class="is-footer"><select data-field="interval" aria-label="Interval">${options(INTERVALS.map((i) => [i, intervalLabel(i)] as const), this.interval)}</select>` +
      `<select data-field="style" aria-label="Chart type">${options(STYLES, this.style)}</select>` +
      '<span class="hm-note"></span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(this.dialog);
    this.grid = this.dialog.querySelector('.sc-charts')!;
    this.note = this.dialog.querySelector('.hm-note')!;
    this.dialog.querySelector('[data-act=close]')!.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.clear());
    this.dialog.addEventListener('change', (e) => this.onChange(e.target as HTMLSelectElement));
    this.grid.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id;
      if (id) {
        this.dialog.close();
        this.opts.onSelect(id);
      }
    });
    this.watcher = new IntersectionObserver((entries) => entries.forEach((e) => this.onSeen(e)), { root: this.grid, rootMargin: '200px' });
    new ResizeObserver(() => requestAnimationFrame(() => this.drawAll())).observe(this.grid);
  }

  get isOpen() {
    return this.dialog.open;
  }

  open(rows: ScreenerRow[]) {
    this.clear();
    this.dialog.showModal();
    this.update(rows);
  }

  // Live prices reorder the screener all the time; the charts keep their places until the matches themselves change.
  update(rows: ScreenerRow[]) {
    this.rows = rows;
    const same = rows.length === this.cards.size && rows.every((r) => this.cards.has(r.id));
    const wait = this.orderedAt + REORDER_MS - Date.now();
    if (!same && wait <= 0) {
      this.arrange();
    } else if (!same) {
      this.timer ??= setTimeout(() => this.arrange(), wait);
    }
    for (const row of rows) {
      const card = this.cards.get(row.id);
      if (card?.seen) {
        this.label(card, row);
      }
    }
  }

  private clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.orderedAt = 0;
    this.watcher.disconnect();
    this.cards.clear();
    this.grid.replaceChildren();
  }

  private onChange(select: HTMLSelectElement) {
    if (select.dataset.field === 'interval') {
      this.interval = select.value;
      for (const card of this.cards.values()) {
        card.candles = null;
      }
      this.load();
    } else {
      this.style = select.value as Style;
    }
    write(KEYS.screenerCharts, { interval: this.interval, style: this.style });
    this.drawAll();
  }

  private arrange() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.orderedAt = Date.now();
    const keep = new Set(this.rows.map((r) => r.id));
    for (const [id, card] of this.cards) {
      if (!keep.has(id)) {
        this.watcher.unobserve(card.el);
        card.el.remove();
        this.cards.delete(id);
      }
    }
    this.rows.forEach((row, i) => {
      const card = this.cards.get(row.id) ?? this.create(row);
      const there = this.grid.children[i];
      if (there !== card.el) {
        this.grid.insertBefore(card.el, there ?? null);
      }
    });
    this.note.textContent = this.rows.length ? `${this.rows.length.toLocaleString('en-US')} ${this.rows.length === 1 ? 'symbol' : 'symbols'}` : 'Nothing matches the screener’s filters.';
  }

  private create(row: ScreenerRow) {
    const el = document.createElement('button');
    el.className = 'sc-chart';
    el.dataset.id = row.id;
    el.title = row.name ?? row.ticker;
    el.innerHTML = '<span><b></b><i></i><em></em></span><canvas></canvas>';
    el.querySelector('b')!.textContent = row.base + (row.quote && !row.id.startsWith(row.quote) ? `/${row.quote}` : '');
    const card: Card = {
      el,
      price: el.querySelector('i')!,
      pct: el.querySelector('em')!,
      canvas: el.querySelector('canvas')!,
      candles: null,
      seen: false,
      asked: '',
    };
    this.cards.set(row.id, card);
    this.label(card, row);
    this.watcher.observe(el);
    return card;
  }

  private label(card: Card, row: ScreenerRow) {
    card.price.textContent = formatPrice(row.price, pricePrecision(row.price));
    card.pct.textContent = `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`;
    card.pct.className = row.changePct >= 0 ? 'up' : 'down';
  }

  private onSeen(e: IntersectionObserverEntry) {
    const card = this.cards.get((e.target as HTMLElement).dataset.id!);
    if (!card) {
      return;
    }
    card.seen = e.isIntersecting;
    if (card.seen) {
      this.load();
      this.draw(card);
    } else {
      // Hundreds of matches would otherwise hold a drawn canvas each.
      card.canvas.width = 0;
    }
  }

  private load() {
    for (const [id, card] of this.cards) {
      if (card.seen && !card.candles) {
        card.candles = this.opts.known(id, this.interval)?.slice(-BARS) ?? null;
      }
      if (card.seen && !card.candles && card.asked !== this.interval) {
        void this.fetch(id, card);
      }
    }
  }

  private async fetch(id: string, card: Card) {
    const interval = (card.asked = this.interval);
    try {
      const candles = await this.opts.candles(id, interval, BARS);
      if (interval === this.interval) {
        card.candles = candles;
        this.draw(card);
      }
    } catch (e) {
      const passing = ['busy', 'network'].includes(feedErrorKind(e));
      if (passing && interval === this.interval) {
        setTimeout(() => {
          card.asked = '';
          if (this.cards.get(id) === card) {
            this.load();
          }
        }, RETRY_MS);
      } else if (interval === this.interval) {
        card.candles = [];
        this.draw(card);
      }
    }
  }

  private drawAll() {
    for (const card of this.cards.values()) {
      if (card.seen) {
        this.draw(card);
      }
    }
  }

  private draw({ canvas, candles }: Card) {
    const { clientWidth: w, clientHeight: h } = canvas;
    const g = w ? canvas.getContext('2d') : null;
    if (!g) {
      return;
    }
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const css = getComputedStyle(this.dialog);
    g.scale(dpr, dpr);
    if (!candles?.length) {
      g.fillStyle = css.getPropertyValue('--muted');
      g.font = `12px ${css.fontFamily}`;
      g.textAlign = 'center';
      g.fillText(candles ? 'No bars' : 'Loading…', w / 2, h / 2);
      return;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of candles) {
      lo = Math.min(lo, c.low);
      hi = Math.max(hi, c.high);
    }
    const pad = 4;
    const y = (v: number) => pad + ((hi - v) / (hi - lo || 1)) * (h - 2 * pad);
    const step = w / BARS;
    const left = w - candles.length * step;
    const x = (i: number) => left + (i + 0.5) * step;
    if (this.style === 'line') {
      g.strokeStyle = css.getPropertyValue('--accent');
      g.lineWidth = 1.5;
      g.beginPath();
      candles.forEach((c, i) => g.lineTo(x(i), y(c.close)));
      g.stroke();
      return;
    }
    const body = Math.max(1, step * 0.7);
    for (const up of [true, false]) {
      const color = css.getPropertyValue(up ? '--up' : '--down');
      g.fillStyle = color;
      candles.forEach((c, i) => {
        if (c.close >= c.open !== up) {
          return;
        }
        g.fillRect(x(i) - 0.5, y(c.high), 1, Math.max(1, y(c.low) - y(c.high)));
        if (this.style === 'candles') {
          const top = y(Math.max(c.open, c.close));
          g.fillRect(x(i) - body / 2, top, body, Math.max(1, y(Math.min(c.open, c.close)) - top));
        } else {
          g.fillRect(x(i) - body / 2, y(c.open), body / 2, 1);
          g.fillRect(x(i), y(c.close), body / 2, 1);
        }
      });
    }
  }
}
