import type { Candle, DataFeed } from '../data/types';
import { escapeHtml } from './html';

const DAY = 86_400_000;
const KEEP_MS = 10 * 60_000;
// History comes in rounds of about eight years, newest first, so the chart draws at once and fills in backwards
// without asking a source for years before its first.
const ROUND = 3000;
// The chart's shape on a wide screen; on a narrow one it is drawn at its own width so its labels stay readable.
const W = 760;
const H = 360;
const MIN_H = 240;
const PAD = { left: 44, right: 12, top: 12, bottom: 24 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COLORS = ['#2962ff', '#ff9800', '#089981', '#f23645', '#9c6ade', '#00bcd4', '#e91e63', '#8bc34a'];

export interface SeasonalYear {
  year: number;
  // Day of the year (0 for Jan 1) and the change since the previous year's last close, as a fraction.
  points: [day: number, change: number][];
}

// The two years of the US presidential cycle that elections fall in, by the year's remainder modulo 4.
export const CYCLES = [
  { id: 'all', label: 'All years', phase: null, title: '' },
  { id: 'election', label: 'Election', phase: 0, title: 'US presidential election year' },
  { id: 'midterm', label: 'Midterm', phase: 2, title: 'US midterm election year' },
] as const;

export type Cycle = (typeof CYCLES)[number]['id'];

const cycleOf = (id: Cycle) => CYCLES.find((c) => c.id === id)!;
const tagOf = (year: number) => CYCLES.find((c) => c.phase === year % 4);

const inCycle = (year: number, cycle: Cycle) => {
  const { phase } = cycleOf(cycle);
  return phase === null || year % 4 === phase;
};

// The year in progress stays in every view: the cycle's years are what it is compared against.
export function yearsIn(years: SeasonalYear[], cycle: Cycle): SeasonalYear[] {
  return years.filter((y, i) => i === years.length - 1 || inCycle(y.year, cycle));
}

// The newest eight years get the palette's colours; older ones spread round the hue wheel.
const colorAt = (fromNewest: number) =>
  fromNewest < COLORS.length ? COLORS[fromNewest] : `hsl(${Math.round((fromNewest * 137.5) % 360)} 45% 55%)`;

const dayOfYear = (t: number) => Math.floor((t - Date.UTC(new Date(t).getUTCFullYear(), 0, 1)) / DAY);

// Each year measured from the last close before it, as most charting platforms do; a symbol's first year, with no
// close before it, from its first close.
export function seasonalYears(candles: Candle[]): SeasonalYear[] {
  const out: SeasonalYear[] = [];
  let base = NaN;
  let prev = NaN;
  let current: SeasonalYear | null = null;
  for (const c of candles) {
    // Daily bars are stamped at the start of their day in the market's zone; noon UTC keeps every zone's day right.
    const t = c.time + DAY / 2;
    const year = new Date(t).getUTCFullYear();
    if (!current || current.year !== year) {
      base = Number.isFinite(prev) ? prev : c.close;
      current = { year, points: [] };
      out.push(current);
    }
    current.points.push([dayOfYear(t), c.close / base - 1]);
    prev = c.close;
  }
  return out;
}

const percent = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;

export class SeasonalsDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly feed: Pick<DataFeed, 'fetchCandles'>;
  private symbol = '';
  private all: SeasonalYear[] = [];
  private years: SeasonalYear[] = [];
  private cycle: Cycle = 'all';
  // Years hidden in the legend, by symbol, for as long as the page is open.
  private readonly hiddenBy = new Map<string, Set<number>>();
  private hidden = new Set<number>();
  private request = 0;
  private readonly kept = new Map<string, { at: number; candles: Candle[] }>();
  private width = W;

  constructor(feed: Pick<DataFeed, 'fetchCandles'>) {
    this.feed = feed;
    this.dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog seasonals-dialog' });
    this.dialog.setAttribute('aria-labelledby', 'seasonals-title');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="seasonals-title"></h3>' +
      `<div class="search-tabs ss-cycles" role="tablist">${CYCLES.map((c) => `<button role="tab" data-cycle="${c.id}">${c.label}</button>`).join('')}</div>` +
      '<div class="ss-body"><svg class="ss-chart" viewBox="0 0 760 360" role="img"></svg><ul class="ss-legend"></ul></div>' +
      '<footer class="is-footer"><span class="ss-note"></span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(this.dialog);
    this.dialog.querySelector('[data-act=close]')!.addEventListener('click', () => this.dialog.close());
    this.dialog.querySelector('.ss-cycles')!.addEventListener('click', (e) => {
      const cycle = (e.target as HTMLElement).closest<HTMLElement>('[data-cycle]')?.dataset.cycle as Cycle | undefined;
      if (!cycle || cycle === this.cycle) {
        return;
      }
      this.cycle = cycle;
      this.show(this.loading);
    });
    this.dialog.querySelector('.ss-legend')!.addEventListener('click', (e) => {
      const year = Number((e.target as HTMLElement).closest<HTMLElement>('[data-year]')?.dataset.year);
      if (!year) {
        return;
      }
      if (this.hidden.has(year)) {
        this.hidden.delete(year);
      } else {
        this.hidden.add(year);
      }
      this.draw(null);
    });
    const svg = this.dialog.querySelector<SVGSVGElement>('.ss-chart')!;
    svg.addEventListener('pointermove', (e) => {
      const box = svg.getBoundingClientRect();
      const x = ((e.clientX - box.left) / box.width) * this.width;
      this.draw(Math.round(((x - PAD.left) / (this.width - PAD.left - PAD.right)) * 365));
    });
    svg.addEventListener('pointerleave', () => this.draw(null));
    new ResizeObserver(() => {
      if (this.dialog.open && this.years.length) {
        this.draw(null);
      }
    }).observe(svg);
  }

  async open(symbol: string, name: string) {
    this.dialog.querySelector('h3')!.textContent = `${name} seasonals`;
    this.symbol = symbol;
    this.all = [];
    this.years = [];
    this.hidden = this.hiddenBy.get(symbol) ?? new Set();
    this.hiddenBy.set(symbol, this.hidden);
    this.status('Loading daily history…');
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    await this.load();
  }

  private loading = false;

  private async load() {
    const id = ++this.request;
    const symbol = this.symbol;
    const kept = this.kept.get(symbol);
    if (kept && Date.now() - kept.at < KEEP_MS) {
      this.all = seasonalYears(kept.candles);
      this.show(false);
      return;
    }
    let candles: Candle[] = [];
    try {
      for (;;) {
        const older = await this.feed.fetchCandles(symbol, '1d', { limit: ROUND, endTime: candles.length ? candles[0].time - 1 : undefined });
        if (id !== this.request) {
          return;
        }
        const first = candles[0]?.time ?? Infinity;
        candles = [...older.filter((c) => c.time < first), ...candles];
        this.all = seasonalYears(candles);
        // A round short of full means the source has nothing older.
        const more = older.length >= ROUND;
        this.show(more);
        if (!more) {
          break;
        }
      }
      this.kept.set(symbol, { at: Date.now(), candles });
    } catch (e) {
      if (id !== this.request) {
        return;
      }
      const message = e instanceof Error ? e.message : 'Couldn’t load daily history.';
      if (candles.length) {
        this.show(false);
        this.dialog.querySelector('.ss-note')!.textContent = `Older years didn’t load: ${message}`;
      } else {
        this.status(message);
      }
    }
  }

  private markCycle() {
    for (const b of this.dialog.querySelectorAll<HTMLElement>('[data-cycle]')) {
      const on = b.dataset.cycle === this.cycle;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
  }

  private show(loading: boolean) {
    this.loading = loading;
    this.markCycle();
    this.years = yearsIn(this.all, this.cycle);
    if (this.years.length === 0) {
      this.status(loading ? 'Loading older years…' : 'No daily history for this symbol.');
      return;
    }
    const latest = this.years.at(-1)!.year;
    const label = cycleOf(this.cycle).label.toLowerCase();
    const peers = this.years.filter((y) => inCycle(y.year, this.cycle)).length;
    const which =
      this.cycle === 'all' ? `${peers} years` : `${peers} ${label} years${inCycle(latest, this.cycle) ? '' : ` and ${latest} so far`}`;
    this.status(`Each year’s change from the previous year’s last close, ${which}${loading ? ', loading older ones…' : '.'}`);
    this.draw(null);
  }

  private status(text: string) {
    this.dialog.querySelector('.ss-note')!.textContent = text;
    if (!this.years.length) {
      this.dialog.querySelector('.ss-chart')!.innerHTML = '';
      this.dialog.querySelector('.ss-legend')!.innerHTML = '';
    }
  }

  // `hover` is a day of the year to read every year's change at, or null for their latest.
  private draw(hover: number | null) {
    const shown = this.years.filter((y) => !this.hidden.has(y.year));
    let lo = 0;
    let hi = 0;
    for (const y of shown) {
      for (const [, v] of y.points) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    const span = hi - lo || 1;
    const svg = this.dialog.querySelector('.ss-chart')!;
    // An <svg>'s clientWidth reads 0 in Chrome; its box has the real width.
    const width = Math.min(W, Math.round(svg.getBoundingClientRect().width) || W);
    const height = width < W ? Math.max(MIN_H, Math.round((width * H) / W)) : H;
    this.width = width;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const x = (day: number) => PAD.left + (day / 365) * (width - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + ((hi - v) / span) * (height - PAD.top - PAD.bottom);
    const monthEvery = (width - PAD.left - PAD.right) / 12 < 30 ? 2 : 1;
    const step = span > 2 ? 0.5 : span > 0.8 ? 0.2 : span > 0.3 ? 0.1 : 0.05;
    let grid = '';
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      grid += `<line class="ss-grid${Math.abs(v) < 1e-9 ? ' ss-zero' : ''}" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" />`;
      grid += `<text class="ss-axis" x="${PAD.left - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${Math.round(v * 100)}%</text>`;
    }
    MONTHS.forEach((m, i) => {
      if (i % monthEvery) {
        return;
      }
      const day = dayOfYear(Date.UTC(2001, i, 1));
      grid += `<text class="ss-axis" x="${x(day + 15).toFixed(1)}" y="${height - 6}" text-anchor="middle">${m}</text>`;
    });
    const latest = this.years.at(-1)?.year;
    // By place in the list, newest first, so years four apart don't share a colour.
    const colorOf = (year: number) => colorAt(this.years.length - 1 - this.years.findIndex((y) => y.year === year));
    const faint = shown.length > 12 ? 0.45 : 0.75;
    const lines = shown
      .map((yr) => {
        const d = yr.points.map(([day, v], i) => `${i ? 'L' : 'M'}${x(day).toFixed(1)},${y(v).toFixed(1)}`).join('');
        return `<path d="${d}" fill="none" stroke="${colorOf(yr.year)}" stroke-width="${yr.year === latest ? 2.5 : 1.2}" opacity="${yr.year === latest ? 1 : faint}" />`;
      })
      .join('');
    const cursor = hover === null || hover < 0 || hover > 365 ? '' : `<line class="ss-cursor" x1="${x(hover)}" x2="${x(hover)}" y1="${PAD.top}" y2="${height - PAD.bottom}" />`;
    this.dialog.querySelector('.ss-chart')!.innerHTML = grid + lines + cursor;
    const valueAt = (yr: SeasonalYear) => {
      if (hover === null) {
        return yr.points.at(-1)?.[1];
      }
      let value: number | undefined;
      for (const [day, v] of yr.points) {
        if (day > hover) {
          break;
        }
        value = v;
      }
      return value;
    };
    this.dialog.querySelector('.ss-legend')!.innerHTML = [...this.years]
      .reverse()
      .map((yr) => {
        const v = valueAt(yr);
        const tag = tagOf(yr.year);
        return (
          `<li data-year="${yr.year}" class="${this.hidden.has(yr.year) ? 'off' : ''}" title="Show or hide ${yr.year}">` +
          `<span class="ss-swatch" style="background:${colorOf(yr.year)}"></span>${yr.year}` +
          (tag && (this.cycle === 'all' || tag.id !== this.cycle) ? `<span class="ss-tag" title="${tag.title}">${tag.label}</span>` : '') +
          `<span class="ss-value ${v === undefined ? '' : v >= 0 ? 'up' : 'down'}">${v === undefined ? '—' : escapeHtml(percent(v))}</span></li>`
        );
      })
      .join('');
  }
}
