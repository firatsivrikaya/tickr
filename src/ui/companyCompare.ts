import type { FinancialHistory } from '../../shared/fundamentals';
import { dateText, numberText } from '../../shared/localeText';
import { priceTicks } from '../chart/scales';
import { growthOf, METRICS, pointsOf, since, yearlyGrowth, type Metric, type Point, type Span } from '../companyHistory';
import { parseSymbol, tickerOf } from '../data/symbols';
import type { Split } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { escapeHtml } from './html';
import { REMOVE_ICON } from './icons';
import { formatUsd } from './screenerQuery';
import { seriesColor } from './seriesColors';
import './companyCompare.css';

export interface CompanyCompareOptions {
  pickSymbol(onPick: (symbol: string) => void): void;
  splits(symbols: string[]): Promise<Record<string, Split[]>>;
}

interface Prefs {
  symbols: string[];
  metric: string;
  span: Span;
  years: number;
  growth: boolean;
}

type Loaded = { history: FinancialHistory; splits: Split[] } | 'loading' | 'none' | 'failed';

const YEAR = 365.25 * 86_400_000;
const SPANS: [Span, string][] = [
  ['year', 'Fiscal years'],
  ['ttm', 'Last 12 months'],
  ['quarter', 'Quarters'],
];
const RANGES: [number, string][] = [
  [5, '5 years'],
  [10, '10 years'],
  [0, 'All years'],
];
const PAD = { left: 60, right: 12, top: 10, bottom: 24 };

function readPrefs(): Prefs {
  const saved = read<Partial<Prefs>>(KEYS.companyCompare);
  return {
    symbols: Array.isArray(saved?.symbols) ? saved.symbols.filter((s) => typeof s === 'string') : [],
    metric: METRICS.find((m) => m.id === saved?.metric)?.id ?? 'revenue',
    span: SPANS.find(([s]) => s === saved?.span)?.[0] ?? 'ttm',
    years: RANGES.find(([y]) => y === saved?.years)?.[0] ?? 10,
    growth: saved?.growth === true,
  };
}

const signed = (v: number, digits: number) =>
  `${v > 0 ? '+' : v < 0 ? '−' : ''}${numberText(Math.abs(v), 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;

export function valueText({ unit }: Pick<Metric, 'unit'>, v: number) {
  const sign = v < 0 ? '−' : '';
  const size = Math.abs(v);
  switch (unit) {
    case 'dollars':
      return sign + formatUsd(size);
    case 'count':
      return sign + formatUsd(size).slice(1);
    case 'perShare':
      return `${sign}$${size.toFixed(2)}`;
    case 'percent':
      return `${sign}${size.toFixed(1)}%`;
  }
}

const closest = (points: Point[], t: number, within: number) => {
  const best = points.reduce<Point | null>((a, p) => (!a || Math.abs(p[0] - t) < Math.abs(a[0] - t) ? p : a), null);
  return best && Math.abs(best[0] - t) <= within ? best : null;
};

export class CompanyCompareDialog {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog cc-dialog' });
  private readonly svg: SVGSVGElement;
  private readonly list: HTMLUListElement;
  private readonly note: HTMLElement;
  private readonly prefs = readPrefs();
  private readonly known = new Map<string, Loaded>();
  private hover: number | null = null;

  constructor(private readonly opts: CompanyCompareOptions) {
    const { dialog, prefs } = this;
    const select = (name: string, label: string, options: [string | number, string][]) =>
      `<select name="${name}" aria-label="${label}">${options.map(([v, text]) => `<option value="${v}">${text}</option>`).join('')}</select>`;
    dialog.setAttribute('aria-labelledby', 'cc-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="cc-title">Compare companies</h3><div class="cc-filters">' +
      select('metric', 'Figure', METRICS.map((m) => [m.id, m.label])) +
      select('span', 'Period', SPANS) +
      select('years', 'How far back', RANGES) +
      '<label data-tip="How much each has grown since the first date they all have"><input type="checkbox" name="growth" />Growth</label>' +
      '<span class="spacer"></span><button class="btn" data-act="add">Add company…</button></div>' +
      '<svg class="cc-chart" role="img"></svg><ul class="cc-list"></ul>' +
      '<footer class="is-footer"><span class="cc-note" aria-live="polite"></span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(dialog);
    this.svg = dialog.querySelector('svg.cc-chart')!;
    this.list = dialog.querySelector('.cc-list')!;
    this.note = dialog.querySelector('.cc-note')!;
    for (const name of ['metric', 'span', 'years'] as const) {
      dialog.querySelector<HTMLSelectElement>(`[name=${name}]`)!.value = String(prefs[name]);
    }
    const growth = dialog.querySelector<HTMLInputElement>('[name=growth]')!;
    growth.checked = prefs.growth;
    dialog.querySelector('.cc-filters')!.addEventListener('change', () => {
      const value = (name: string) => dialog.querySelector<HTMLSelectElement>(`[name=${name}]`)!.value;
      Object.assign(prefs, { metric: value('metric'), span: value('span'), years: Number(value('years')), growth: growth.checked });
      this.changed();
    });
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-act=add]')!.addEventListener('click', () => this.opts.pickSymbol((s) => this.add(s)));
    this.list.addEventListener('click', (e) => {
      const symbol = (e.target as HTMLElement).closest<HTMLElement>('[data-remove]')?.dataset.remove;
      if (symbol) {
        prefs.symbols = prefs.symbols.filter((s) => s !== symbol);
        this.changed();
      }
    });
    const point = (e: PointerEvent | null) => {
      this.hover = e ? e.clientX - this.svg.getBoundingClientRect().left : null;
      this.draw();
    };
    this.svg.addEventListener('pointermove', point);
    this.svg.addEventListener('pointerdown', point);
    this.svg.addEventListener('pointerleave', () => point(null));
    new ResizeObserver(() => requestAnimationFrame(() => this.draw())).observe(this.svg);
  }

  // Goes on with the last comparison, unless there is none or this company is to join it.
  open(symbol: string, joins: boolean) {
    this.dialog.showModal();
    if (joins || !this.prefs.symbols.length) {
      this.add(symbol);
    } else {
      this.changed();
    }
  }

  private add(symbol: string) {
    if (parseSymbol(symbol).market === 'us' && !this.prefs.symbols.includes(symbol)) {
      this.prefs.symbols.push(symbol);
    }
    this.changed();
  }

  private changed() {
    write(KEYS.companyCompare, this.prefs);
    for (const symbol of this.prefs.symbols) {
      const known = this.known.get(symbol);
      if (!known || known === 'failed') {
        void this.load(symbol);
      }
    }
    this.draw();
  }

  private async load(symbol: string) {
    this.known.set(symbol, 'loading');
    const splits = this.opts.splits([symbol]).then((all) => all[symbol] ?? [], () => []);
    try {
      const res = await fetch(`/api/fundamentals/history?symbol=${encodeURIComponent(symbol)}`);
      if (!res.ok) {
        throw new Error(String(res.status));
      }
      this.known.set(symbol, res.status === 204 ? 'none' : { history: (await res.json()) as FinancialHistory, splits: await splits });
    } catch {
      this.known.set(symbol, 'failed');
    }
    this.draw();
  }

  private lines(metric: Metric): Point[][] {
    const { symbols, span, years, growth } = this.prefs;
    const from = years ? Date.now() - (years + 0.3) * YEAR : -Infinity;
    const all = symbols.map((s) => {
      const known = this.known.get(s);
      return typeof known === 'object' ? since(pointsOf(known.history, metric, span, known.splits), from) : [];
    });
    return growth && metric.unit !== 'percent' ? growthOf(all) : all;
  }

  private draw() {
    if (!this.dialog.open) {
      return;
    }
    const metric = METRICS.find((m) => m.id === this.prefs.metric)!;
    const isGrowth = this.prefs.growth && metric.unit !== 'percent';
    this.dialog.querySelector<HTMLInputElement>('[name=growth]')!.disabled = metric.unit === 'percent';
    const lines = this.lines(metric);
    const text = (v: number) => (isGrowth ? signed(v, 0) : valueText(metric, v));
    const mark = (v: number) => (metric.unit === 'percent' ? `${v < 0 ? '−' : ''}${Number(Math.abs(v).toFixed(1))}%` : v ? text(v).replace(/\.0+(?=[KMBT]?$)/, '') : isGrowth ? '0%' : metric.unit === 'count' ? '0' : '$0');
    const at = this.chart(lines, mark);
    this.list.innerHTML = this.prefs.symbols
      .map((s, k) => {
        const known = this.known.get(s);
        const points = lines[k];
        const shown = at === null ? points.at(-1) : closest(points, at, this.prefs.span === 'year' ? YEAR / 2 : YEAR / 8);
        const grown = isGrowth || metric.unit === 'percent' ? null : yearlyGrowth(points);
        const name = typeof known === 'object' ? known.history.name : '';
        const state = known === 'loading' ? 'Loading…' : known === 'none' ? 'No SEC figures' : known === 'failed' ? 'Couldn’t load' : '–';
        return (
          `<li><i style="background:${seriesColor(k)}"></i><span><b>${escapeHtml(tickerOf(s))}</b><small>${escapeHtml(name)}</small></span>` +
          `<span>${shown ? text(shown[1]) : state}</span><span>${grown === null ? '' : `${signed(grown, 1)} a year`}</span>` +
          `<button class="icon-btn" data-remove="${escapeHtml(s)}" aria-label="Remove ${escapeHtml(tickerOf(s))}">${REMOVE_ICON}</button></li>`
        );
      })
      .join('');
    this.note.textContent = !this.prefs.symbols.length
      ? 'Add US companies to compare what they report to the SEC.'
      : at !== null
        ? `Around ${dateText(at, 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`
        : isGrowth && lines.some((l, k) => !l.length && typeof this.known.get(this.prefs.symbols[k]) === 'object')
          ? 'A company that starts with a loss, or has no such figure, has no growth to show.'
          : 'From SEC filings, each at the day its period ended.';
  }

  // Draws the lines, and gives the moment under the pointer.
  private chart(lines: Point[][], text: (v: number) => string): number | null {
    const { svg, hover } = this;
    const [w, h] = [svg.clientWidth, svg.clientHeight];
    const all = lines.flat();
    if (!all.length || !w) {
      svg.innerHTML = '';
      return null;
    }
    const times = all.map(([t]) => t);
    const values = all.map(([, v]) => v);
    const [first, last] = [Math.min(...times), Math.max(...times)];
    let [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
    const spare = (high - low || 1) * 0.05;
    [low, high] = [low && low - spare, high && high + spare];
    const x = (t: number) => PAD.left + ((t - first) / (last - first || 1)) * (w - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + ((high - v) / (high - low || 1)) * (h - PAD.top - PAD.bottom);
    const rows = priceTicks(low, high, (h - PAD.top - PAD.bottom) * 0.7).ticks.map(
      (v) => `<line x1="${PAD.left}" x2="${w - PAD.right}" y1="${y(v)}" y2="${y(v)}"${v === 0 ? ' class="zero"' : ''} /><text x="${PAD.left - 8}" y="${y(v) + 4}" text-anchor="end">${text(v)}</text>`,
    );
    const [from, to] = [new Date(first).getUTCFullYear() + 1, new Date(last).getUTCFullYear()];
    const every = Math.max(1, Math.ceil(((to - from + 1) * 44) / (w - PAD.left - PAD.right)));
    for (let year = from; year <= to; year += every) {
      const at = x(Date.UTC(year, 0, 1));
      rows.push(`<line x1="${at}" x2="${at}" y1="${PAD.top}" y2="${h - PAD.bottom}" /><text x="${at}" y="${h - 6}" text-anchor="middle">${year}</text>`);
    }
    const drawn = lines.map((points, k) => {
      const path = points.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('');
      return points.length === 1
        ? `<circle cx="${x(points[0][0])}" cy="${y(points[0][1])}" r="3.5" fill="${seriesColor(k)}" />`
        : `<path d="${path}" stroke="${seriesColor(k)}" />`;
    });
    let at: number | null = null;
    if (hover !== null && hover >= PAD.left && hover <= w - PAD.right) {
      at = closest(all, first + ((hover - PAD.left) / (w - PAD.left - PAD.right)) * (last - first), Infinity)![0];
      drawn.push(`<line class="cursor" x1="${x(at)}" x2="${x(at)}" y1="${PAD.top}" y2="${h - PAD.bottom}" />`);
      const under = at;
      lines.forEach((points, k) => {
        const p = closest(points, under, this.prefs.span === 'year' ? YEAR / 2 : YEAR / 8);
        if (p) {
          drawn.push(`<circle cx="${x(p[0])}" cy="${y(p[1])}" r="3.5" fill="${seriesColor(k)}" />`);
        }
      });
    }
    svg.innerHTML = rows.join('') + drawn.join('');
    return at;
  }
}
