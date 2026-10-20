import { formatPrice, pricePrecision } from '../chart/format';
import type { ScreenerInfo, ScreenerListener, ScreenerMarket, ScreenerRow } from '../data/screener';
import type { ConnectionState } from '../data/types';
import { escapeHtml } from './html';

const TILES = 50;
// Change at which a tile reaches its full colour, in percent.
const FULL_AT = 3;
const RELAYOUT_MS = 60_000;
const STABLES = new Set(['U', 'DAI', 'EUR', 'EURI', 'AEUR', 'GBP', 'TRY', 'BRL', 'JPY', 'AUD', 'ZAR', 'PAX']);

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HeatmapMarket = ScreenerMarket;

export interface HeatmapOptions {
  start(market: HeatmapMarket, onRows: ScreenerListener, onState: (s: ConnectionState) => void): (() => void) | null;
  onSelect(symbol: string): void;
}

const isStable = (base: string) => base.includes('USD') || STABLES.has(base);
// Tokenized stocks trade as the ticker with a B (TSLAB, NVDAB); they belong on the stocks map. Three-letter bases
// ending in B are real coins (BNB, ARB) apart from Micron's.
const isStockToken = (base: string) => base === 'MUB' || (base.length >= 4 && base.endsWith('B') && base !== 'SHIB');

// The biggest symbols to tile: crypto by dollar volume against USDT without stablecoins, tokenized stocks or (among
// perpetuals) contracts on stocks and commodities; US stocks from the most active list.
export function heatmapRows(rows: ScreenerRow[], market: HeatmapMarket): ScreenerRow[] {
  const picked = rows.filter((r) => {
    if (!(r.volumeUsd > 0)) {
      return false;
    }
    if (market === 'us') {
      return r.lists?.includes('active') ?? false;
    }
    if (market === 'perps') {
      return r.quote === 'USDT' && !isStable(r.base) && !r.tradfi;
    }
    return r.quote === 'USDT' && !isStable(r.base) && !isStockToken(r.base);
  });
  return picked.sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, TILES);
}

function worst(sum: number, min: number, max: number, side: number) {
  const s2 = side * side;
  return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
}

// Squarified treemap (Bruls, Huizing and van Wijk): rectangles with areas in proportion to `values`, which must be
// sorted from largest to smallest, kept as close to square as the order allows.
export function squarify(values: number[], width: number, height: number): Rect[] {
  const total = values.reduce((a, v) => a + v, 0);
  const out: Rect[] = [];
  if (!(total > 0) || width <= 0 || height <= 0) {
    return values.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  }
  const areas = values.map((v) => (v / total) * width * height);
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    let end = i + 1;
    let sum = areas[i];
    let min = areas[i];
    let max = areas[i];
    while (end < areas.length) {
      const a = areas[end];
      if (worst(sum + a, Math.min(min, a), Math.max(max, a), side) > worst(sum, min, max, side)) {
        break;
      }
      sum += a;
      min = Math.min(min, a);
      max = Math.max(max, a);
      end++;
    }
    const thickness = sum / side;
    let along = 0;
    for (let k = i; k < end; k++) {
      const length = areas[k] / thickness;
      out.push(w >= h ? { x, y: y + along, w: thickness, h: length } : { x: x + along, y, w: length, h: thickness });
      along += length;
    }
    if (w >= h) {
      x += thickness;
      w -= thickness;
    } else {
      y += thickness;
      h -= thickness;
    }
    i = end;
  }
  return out;
}

export function tileColor(changePct: number) {
  const weight = Math.round(Math.min(1, Math.abs(changePct) / FULL_AT) ** 0.7 * 100);
  return `color-mix(in srgb, var(${changePct >= 0 ? '--up' : '--down'}) ${weight}%, var(--hm-flat))`;
}

const percent = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;

// Live tiles for the biggest symbols of a market, sized by 24h volume and coloured by 24h change.
export class HeatmapDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly map: HTMLElement;
  private readonly note: HTMLElement;
  private readonly market: HTMLSelectElement;
  private readonly opts: HeatmapOptions;
  private readonly tiles = new Map<string, HTMLButtonElement>();
  private rows: ScreenerRow[] = [];
  private shown: ScreenerRow[] = [];
  private info: ScreenerInfo | undefined;
  private laidOutAt = 0;
  private stop: (() => void) | null = null;
  private frame = 0;

  constructor(opts: HeatmapOptions) {
    this.opts = opts;
    this.dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog heatmap-dialog' });
    this.dialog.setAttribute('aria-labelledby', 'heatmap-title');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="heatmap-title">Market heatmap</h3>' +
      '<div class="hm-map" role="group" aria-label="Heatmap tiles"></div>' +
      '<footer class="is-footer"><select class="hm-market" aria-label="Market">' +
      '<option value="crypto">Crypto</option><option value="perps">Crypto perps</option><option value="us">US stocks</option></select>' +
      '<span class="hm-note"></span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(this.dialog);
    this.map = this.dialog.querySelector('.hm-map')!;
    this.note = this.dialog.querySelector('.hm-note')!;
    this.market = this.dialog.querySelector('.hm-market')!;
    this.dialog.querySelector('[data-act=close]')!.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.disconnect());
    this.market.addEventListener('change', () => this.connect());
    this.map.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id;
      if (!id) {
        return;
      }
      this.dialog.close();
      this.opts.onSelect(id);
    });
    new ResizeObserver(() => {
      if (this.dialog.open) {
        this.laidOutAt = 0;
        this.render();
      }
    }).observe(this.map);
  }

  open(market: HeatmapMarket) {
    this.market.value = market;
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.connect();
  }

  private connect() {
    this.disconnect();
    this.rows = [];
    this.info = undefined;
    this.laidOutAt = 0;
    this.render();
    this.setNote('Loading…');
    this.stop = this.opts.start(
      this.market.value as HeatmapMarket,
      (rows, changed, info) => {
        this.rows = rows;
        this.info = info ?? this.info;
        if (changed === null) {
          this.laidOutAt = 0;
        }
        this.schedule();
      },
      (state) => {
        if (state === 'closed') {
          this.setNote('Can’t reach the market data. Retrying…');
        } else if (state === 'open' && this.shown.length) {
          this.describe();
        }
      },
    );
    if (!this.stop) {
      this.setNote('This market has no data source right now.');
    }
  }

  private disconnect() {
    this.stop?.();
    this.stop = null;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private schedule() {
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
    }
  }

  private setNote(text: string) {
    this.note.textContent = text;
  }

  private describe() {
    const delay = this.info?.delayedMinutes ? ` Delayed ${this.info.delayedMinutes} min.` : '';
    const what =
      this.market.value === 'us'
        ? 'Most active stocks, sized by today’s dollar volume; colour is the change from the last close.'
        : `Top ${this.shown.length} coin${this.market.value === 'perps' ? ' perpetuals' : 's'}, sized by 24h volume; colour is the 24h change.`;
    this.setNote(what + delay);
  }

  private render() {
    const relayout = Date.now() - this.laidOutAt > RELAYOUT_MS;
    if (relayout) {
      this.shown = heatmapRows(this.rows, this.market.value as HeatmapMarket);
    } else {
      const latest = new Map(this.rows.map((r) => [r.id, r]));
      this.shown = this.shown.map((r) => latest.get(r.id) ?? r);
    }
    if (relayout) {
      this.layout();
    }
    for (const row of this.shown) {
      const tile = this.tiles.get(row.id);
      if (tile) {
        this.fill(tile, row);
      }
    }
    if (this.shown.length) {
      this.describe();
    }
  }

  private layout() {
    const { clientWidth: width, clientHeight: height } = this.map;
    if (!width || !this.shown.length) {
      return;
    }
    this.laidOutAt = Date.now();
    const rects = squarify(
      this.shown.map((r) => r.volumeUsd),
      width,
      height,
    );
    const keep = new Set(this.shown.map((r) => r.id));
    for (const [id, tile] of this.tiles) {
      if (!keep.has(id)) {
        tile.remove();
        this.tiles.delete(id);
      }
    }
    this.shown.forEach((row, i) => {
      let tile = this.tiles.get(row.id);
      if (!tile) {
        tile = document.createElement('button');
        tile.className = 'hm-tile';
        tile.dataset.id = row.id;
        this.tiles.set(row.id, tile);
        this.map.append(tile);
      }
      const r = rects[i];
      tile.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
      const size = Math.min(r.w / 4, r.h / 2.6, 28);
      tile.style.fontSize = `${Math.max(10, size)}px`;
      tile.dataset.size = r.w < 36 || r.h < 22 ? 'none' : r.h < 40 || size < 12 ? 'name' : 'full';
      tile.dataset.text = '';
    });
  }

  private fill(tile: HTMLButtonElement, row: ScreenerRow) {
    const pct = percent(row.changePct);
    const price = formatPrice(row.price, pricePrecision(row.price));
    const text = `${row.base}|${pct}|${price}|${tile.dataset.size}`;
    tile.style.background = tileColor(row.changePct);
    if (tile.dataset.text === text) {
      return;
    }
    tile.dataset.text = text;
    tile.title = `${row.ticker}  ${price}  ${pct}`;
    tile.setAttribute('aria-label', `${row.base} ${pct}`);
    if (tile.dataset.size === 'none') {
      tile.innerHTML = '';
    } else if (tile.dataset.size === 'name') {
      tile.innerHTML = `<b>${escapeHtml(row.base)}</b>`;
    } else {
      tile.innerHTML = `<b>${escapeHtml(row.base)}</b><span>${escapeHtml(pct)}</span><small>${escapeHtml(price)}</small>`;
    }
  }
}
