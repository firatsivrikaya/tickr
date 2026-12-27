import { formatPrice, pricePrecision } from '../chart/format';
import type { ScreenerInfo, ScreenerListener, ScreenerMarket, ScreenerRow } from '../data/screener';
import { startStocksScreener } from '../data/stocksScreener';
import { symbolId } from '../data/symbols';
import type { ConnectionState } from '../data/types';
import type { WireSectorRow } from '../../shared/stocks';
import { escapeHtml } from './html';

const TILES = 50;
const FULL_AT: Record<string, number> = { '1D': 3, '1W': 6, '1M': 12, '3M': 20, '6M': 30, YTD: 40, '1Y': 40 };
const SPAN_WORDS: Record<string, string> = {
  '1D': 'the last close',
  '1W': 'a week ago',
  '1M': 'a month ago',
  '3M': 'three months ago',
  '6M': 'six months ago',
  YTD: 'the end of last year',
  '1Y': 'a year ago',
};
const HEAD = 16;
const RELAYOUT_MS = 60_000;
const STABLES = new Set(['U', 'DAI', 'EUR', 'EURI', 'AEUR', 'GBP', 'TRY', 'BRL', 'JPY', 'AUD', 'ZAR', 'PAX']);

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HeatmapMarket = ScreenerMarket | 'sp500';

export interface HeatmapOptions {
  stockTokens(): Promise<string[]>;
  start(market: ScreenerMarket, onRows: ScreenerListener, onState: (s: ConnectionState) => void): (() => void) | null;
  onSelect(symbol: string): void;
}

const isStable = (base: string) => base.includes('USD') || STABLES.has(base);
export function heatmapRows(rows: ScreenerRow[], market: ScreenerMarket, stockTokens: ReadonlySet<string> = new Set()): ScreenerRow[] {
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
    return r.quote === 'USDT' && !isStable(r.base) && !stockTokens.has(r.base);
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

export interface Block extends Rect {
  name: string;
  rows: ScreenerRow[];
  tiles: Rect[];
}

// Each sector in proportion to what its stocks are worth, and in it each stock, under the sector's name where it fits.
export function sectorBlocks(rows: ScreenerRow[], width: number, height: number): Block[] {
  const sectors = new Map<string, ScreenerRow[]>();
  for (const r of [...rows].sort((a, b) => b.volumeUsd - a.volumeUsd)) {
    sectors.set(r.sector!, [...(sectors.get(r.sector!) ?? []), r]);
  }
  const worth = (all: ScreenerRow[]) => all.reduce((sum, r) => sum + r.volumeUsd, 0);
  const ordered = [...sectors].sort((a, b) => worth(b[1]) - worth(a[1]));
  const rects = squarify(ordered.map(([, all]) => worth(all)), width, height);
  return ordered.map(([name, all], i) => {
    const r = rects[i];
    const head = r.h > 4 * HEAD && r.w > 60 ? HEAD : 0;
    const tiles = squarify(all.map((x) => x.volumeUsd), Math.max(0, r.w - 2), Math.max(0, r.h - head - 2));
    return { ...r, name, rows: all, tiles: tiles.map((t) => ({ ...t, x: r.x + 1 + t.x, y: r.y + head + 1 + t.y })) };
  });
}

// A sector's own change: that of its stocks together, by what they were worth before it.
export function sectorChange(rows: ScreenerRow[]) {
  const known = rows.filter((r) => Number.isFinite(r.changePct));
  const before = known.reduce((sum, r) => sum + r.volumeUsd / (1 + r.changePct / 100), 0);
  return before > 0 ? (known.reduce((sum, r) => sum + r.volumeUsd, 0) / before - 1) * 100 : NaN;
}

export function tileColor(changePct: number, fullAt = 3) {
  if (!Number.isFinite(changePct)) {
    return 'var(--hm-flat)';
  }
  const weight = Math.round(Math.min(1, Math.abs(changePct) / fullAt) ** 0.7 * 100);
  return `color-mix(in srgb, var(${changePct >= 0 ? '--up' : '--down'}) ${weight}%, var(--hm-flat))`;
}

// How many of a tile's lines fit (name, change, price) and how large, with none under 11 px.
export function tileText(width: number, height: number): { font: number; lines: number } {
  const font = Math.min(width / 4, height / 3, 28);
  if (font >= 14) {
    return { font, lines: height >= font * 1.3 + 32 ? 3 : 2 };
  }
  const name = Math.min(width / 4, height / 1.5, 14);
  return name >= 11 ? { font: name, lines: 1 } : { font: 11, lines: 0 };
}

const percent = (v: number) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` : '–');

const sectorRow = (w: WireSectorRow): ScreenerRow => ({
  id: symbolId(w.x, w.s),
  ticker: w.s,
  base: w.s,
  quote: w.x,
  price: w.p,
  change: NaN,
  changePct: w.ch ?? NaN,
  high: NaN,
  low: NaN,
  quoteVolume: w.size,
  volumeUsd: w.size,
  range: NaN,
  name: w.n,
  sector: w.sector,
});

export class HeatmapDialog {
  private stockTokens: ReadonlySet<string> = new Set();
  private readonly dialog: HTMLDialogElement;
  private readonly map: HTMLElement;
  private readonly note: HTMLElement;
  private readonly market: HTMLSelectElement;
  private readonly span: HTMLSelectElement;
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
      '<option value="crypto">Crypto</option><option value="perps">Crypto perps</option><option value="sp500">S&amp;P 500 by sector</option><option value="us">Most active US stocks</option></select>' +
      `<select class="hm-span" aria-label="Change over">${Object.keys(FULL_AT).map((s) => `<option>${s}</option>`).join('')}</select>` +
      '<span class="hm-note"></span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(this.dialog);
    this.map = this.dialog.querySelector('.hm-map')!;
    this.note = this.dialog.querySelector('.hm-note')!;
    this.market = this.dialog.querySelector('.hm-market')!;
    this.span = this.dialog.querySelector('.hm-span')!;
    this.span.addEventListener('change', () => this.connect());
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

  open(market: ScreenerMarket) {
    this.market.value = market === 'us' ? 'sp500' : market;
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    void this.opts.stockTokens().then((tokens) => {
      this.stockTokens = new Set(tokens);
      this.laidOutAt = 0;
      this.render();
    });
    this.connect();
  }

  private connect() {
    this.disconnect();
    if (this.map.dataset.market !== this.market.value) {
      this.map.dataset.market = this.market.value;
      this.map.replaceChildren();
      this.tiles.clear();
    }
    this.rows = [];
    this.info = undefined;
    this.laidOutAt = 0;
    this.render();
    this.span.hidden = !this.isSectors;
    this.setNote('Loading…');
    const onRows: ScreenerListener = (rows, changed, info) => {
        this.rows = rows;
        this.info = info ?? this.info;
        if (changed === null) {
          this.laidOutAt = 0;
        }
        this.schedule();
    };
    const onState = (state: ConnectionState) => {
      if (state === 'closed') {
        this.setNote('Can’t reach the market data. Retrying…');
      } else if (state === 'open' && this.shown.length) {
        this.describe();
      }
    };
    this.stop = this.isSectors
      ? startStocksScreener({ fetch: (url) => fetch(url), url: `/api/sp500?span=${this.span.value}` }, sectorRow, onRows, onState)
      : this.opts.start(this.market.value as ScreenerMarket, onRows, onState);
    if (!this.stop) {
      this.setNote('This market has no data source right now.');
    }
  }

  private get isSectors() {
    return this.market.value === 'sp500';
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
    const what = this.isSectors
      ? `Sized by market value; color is the change since ${SPAN_WORDS[this.span.value]}.`
      : this.market.value === 'us'
        ? 'Most active stocks, sized by today’s dollar volume; colour is the change from the last close.'
        : `Top ${this.shown.length} coin${this.market.value === 'perps' ? ' perpetuals' : 's'}, sized by 24h volume; colour is the 24h change.`;
    this.setNote(what + delay);
  }

  private render() {
    const relayout = Date.now() - this.laidOutAt > RELAYOUT_MS;
    if (relayout) {
      this.shown = this.isSectors ? this.rows : heatmapRows(this.rows, this.market.value as ScreenerMarket, this.stockTokens);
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
    const blocks = this.isSectors ? sectorBlocks(this.shown, width, height) : [];
    if (this.isSectors) {
      this.shown = blocks.flatMap((b) => b.rows);
    }
    const rects = this.isSectors
      ? blocks.flatMap((b) => b.tiles)
      : squarify(
          this.shown.map((r) => r.volumeUsd),
          width,
          height,
        );
    this.map.querySelectorAll('.hm-sector').forEach((el) => el.remove());
    for (const b of blocks.filter((b) => b.tiles[0].y - b.y > HEAD)) {
      const head = Object.assign(document.createElement('div'), { className: 'hm-sector' });
      head.style.cssText = `left:${b.x + 1}px;top:${b.y}px;width:${b.w - 2}px`;
      head.innerHTML = `<b>${escapeHtml(b.name)}</b> ${percent(sectorChange(b.rows))}`;
      this.map.append(head);
    }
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
      const { font, lines } = tileText(r.w, r.h);
      tile.style.fontSize = `${font}px`;
      tile.dataset.size = String(lines);
      tile.dataset.text = '';
    });
  }

  private fill(tile: HTMLButtonElement, row: ScreenerRow) {
    const pct = percent(row.changePct);
    const price = formatPrice(row.price, pricePrecision(row.price));
    const text = `${row.base}|${pct}|${price}|${tile.dataset.size}`;
    tile.style.background = tileColor(row.changePct, this.isSectors ? FULL_AT[this.span.value] : undefined);
    if (tile.dataset.text === text) {
      return;
    }
    tile.dataset.text = text;
    tile.title = `${row.sector ? `${row.name} · ` : ''}${row.ticker}  ${price}  ${pct}`;
    tile.setAttribute('aria-label', `${row.base} ${pct}`);
    const lines = [`<b>${escapeHtml(row.base)}</b>`, `<span>${escapeHtml(pct)}</span>`, `<small>${escapeHtml(price)}</small>`];
    tile.innerHTML = lines.slice(0, Number(tile.dataset.size)).join('');
  }
}
