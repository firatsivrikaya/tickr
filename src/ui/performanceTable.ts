import { formatPrice, pricePrecision } from '../chart/format';
import { indexInfo } from '../data/indices';
import { isPerpetual, pairOf, parseSymbol, tickerOf } from '../data/symbols';
import type { Candle, DataFeed, Ticker } from '../data/types';
import { download, toCsv } from '../export';
import type { ScreenRule } from '../indicators/rules';
import { KEYS } from '../keys';
import { basesOf, changeSince, SPANS, tradedPerDay, volatilityOf, yearRange } from '../performance';
import ratingScript from '../pine/bundled/technical-ratings.pine?raw';
import { read, write } from '../storage';
import type { WatchlistData } from '../store';
import { escapeHtml } from './html';
import { RuleScan } from './ruleScan';
import { formatUsd } from './screenerQuery';
import './performanceTable.css';

export interface PerformanceTableOptions {
  lists(): WatchlistData[];
  daily(symbol: string): Promise<Candle[]>;
  tickers: DataFeed['subscribeTickers'];
  onSelect(symbol: string): void;
}

export interface Stats {
  close: number;
  bases: (number | null)[];
  low: number;
  high: number;
  volatility: number | null;
  traded: number | null;
}

type Key = 'symbol' | 'price' | 'today' | `span${number}` | 'range' | 'volatility' | 'traded' | 'rating';
type Values = Record<string, number | null>;

const BENCHMARK = 'ARCA:SPY';
const KEEP_MS = 10 * 60_000;
const COINS_AT_ONCE = 6;
const SORT_EVERY_MS = 400;
const RATING = 'script:ratings';
const RATING_RULE: ScreenRule = { id: RATING, params: {}, left: { kind: 'plot', plot: 0 }, op: 'above', right: { kind: 'value', value: 0 } };
const SPAN_NAMES = ['a week', 'a month', 'three months', 'six months', 'this year so far', 'a year'];
const COLUMNS: [key: Key, label: string, title: string][] = [
  ['symbol', 'Symbol', ''],
  ['price', 'Last', 'Last price'],
  ['today', 'Today', 'Change today, or over 24 hours for crypto'],
  ...SPANS.map(([label], k): [Key, string, string] => [`span${k}`, label, `Change over ${SPAN_NAMES[k]}`]),
  ['range', '52-week range', 'Where the price is between the lowest and the highest of the last year'],
  ['volatility', 'Volatility', 'How much it moves from day to day, over the last 30 days, as a yearly figure'],
  ['traded', 'Avg $ volume', 'Dollars traded a day, on average over the last 30 days'],
  ['rating', 'Rating', 'The daily Technical Ratings indicator: 15 moving averages and 11 oscillators'],
];
const CHANGES = new Set<Key>(['today', ...SPANS.map((_, k): Key => `span${k}`)]);
const AVERAGED = new Set<Key>([...CHANGES, 'range', 'volatility', 'rating']);

export function ratingWord(r: number) {
  return r > 0.5 ? 'Strong buy' : r > 0.1 ? 'Buy' : r >= -0.1 ? 'Neutral' : r >= -0.5 ? 'Sell' : 'Strong sell';
}

const inDollars = (symbol: string) => {
  const { market, ticker } = parseSymbol(symbol);
  return market === 'us' || (market === 'crypto' && /USD[A-Z0-9]{0,2}$/.test(pairOf(ticker)));
};

export function statsOf(symbol: string, daily: readonly Candle[], now = Date.now()): Stats | null {
  if (!daily.length) {
    return null;
  }
  return {
    close: daily[daily.length - 1].close,
    bases: basesOf(daily, now),
    ...yearRange(daily, now),
    volatility: volatilityOf(daily, parseSymbol(symbol).market === 'crypto' ? 365 : 252, now),
    traded: inDollars(symbol) ? tradedPerDay(daily, now) : null,
  };
}

export function valuesOf(stats: Stats | null | undefined, ticker: Ticker | undefined, rating: number | null | undefined): Values {
  const price = ticker?.price ?? stats?.close ?? null;
  const out: Values = { price, today: ticker ? ticker.changePct / 100 : null, rating: rating ?? null, range: null, volatility: stats?.volatility ?? null, traded: stats?.traded ?? null };
  SPANS.forEach((_, k) => {
    out[`span${k}`] = stats && price !== null ? changeSince(price, stats.bases[k]) : null;
  });
  if (stats && price !== null) {
    const [low, high] = [Math.min(stats.low, price), Math.max(stats.high, price)];
    out.range = high > low ? (price - low) / (high - low) : null;
  }
  return out;
}

export function averageOf(rows: Values[]): Values {
  return Object.fromEntries(
    [...AVERAGED].map((key) => {
      const known = rows.map((r) => r[key]).filter((v) => v !== null);
      return [key, known.length ? known.reduce((sum, v) => sum + v, 0) / known.length : null];
    }),
  );
}

// How much more or less it rose than the index did.
export function against(values: Values, index: Values): Values {
  const out = { ...values };
  for (const key of CHANGES) {
    const [own, other] = [values[key], index[key]];
    out[key] = own === null || other === null ? null : own - other;
  }
  return out;
}

const NONE = '<td class="none">–</td>';
const tone = (v: number) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

function cell(key: Key, v: number | null | undefined) {
  if (v === null || v === undefined) {
    return NONE;
  }
  if (CHANGES.has(key)) {
    const pct = Math.round(v * 1000) / 10 || 0;
    return `<td class="${tone(pct)}">${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(1)}%</td>`;
  }
  switch (key) {
    case 'price':
      return `<td>${formatPrice(v, pricePrecision(v))}</td>`;
    case 'range': {
      const at = Math.round(v * 100);
      return `<td><div class="if-range-bar" role="img" aria-label="${at}% of the way up" data-tip="${at}% of the way from its low to its high"><i style="left:${at}%"></i></div></td>`;
    }
    case 'volatility':
      return `<td>${(v * 100).toFixed(0)}%</td>`;
    case 'traded':
      return `<td>${formatUsd(v)}</td>`;
    default:
      return `<td class="${v > 0.1 ? 'up' : v < -0.1 ? 'down' : ''}">${ratingWord(v)}</td>`;
  }
}

const cells = (values: Values) => COLUMNS.slice(1).map(([key]) => cell(key, values[key])).join('');

interface Prefs {
  list: string;
  key: Key;
  dir: 1 | -1;
  against: boolean;
}

function readPrefs(): Prefs {
  const saved = read<Partial<Prefs>>(KEYS.performance);
  return {
    list: typeof saved?.list === 'string' ? saved.list : '',
    key: COLUMNS.find(([key]) => key === saved?.key)?.[0] ?? 'span1',
    dir: saved?.dir === 1 ? 1 : -1,
    against: saved?.against === true,
  };
}

export class PerformanceTable {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog pt-dialog' });
  private readonly body: HTMLTableSectionElement;
  private readonly foot: HTMLTableSectionElement;
  private readonly source: HTMLSelectElement;
  private readonly note: HTMLElement;
  private readonly prefs = readPrefs();
  private readonly found = new Map<string, { at: number; stats: Stats | null; rating?: number | null }>();
  private readonly prices = new Map<string, Ticker>();
  private readonly changed = new Set<string>();
  private readonly scan = new RuleScan();
  private symbols: string[] = [];
  private order: string[] = [];
  private readonly rows = new Map<string, HTMLTableRowElement>();
  private sortedAt = 0;
  private asked = new Set<string>();
  private turn = 0;
  private frame = 0;
  private sorting = false;
  private unfollow = () => {};

  constructor(private readonly opts: PerformanceTableOptions) {
    const { dialog } = this;
    dialog.setAttribute('aria-labelledby', 'pt-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="pt-title">Performance</h3>' +
      '<div class="pt-filters"><select aria-label="Symbols"></select><label data-tip="How much more or less each one rose than the S&P 500 fund SPY">' +
      '<input type="checkbox" />Against the S&P 500</label></div>' +
      `<div class="pt-scroll"><table><thead><tr>${COLUMNS.map(
        ([key, label, title]) => `<th scope="col" data-key="${key}"><button${title ? ` data-tip="${title}"` : ''}>${label}</button></th>`,
      ).join('')}</tr></thead><tbody></tbody><tfoot></tfoot></table></div>` +
      '<footer class="is-footer"><span class="pt-note" aria-live="polite"></span><span class="spacer"></span>' +
      '<button class="btn" data-act="csv">Save as CSV</button><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(dialog);
    this.body = dialog.querySelector('tbody')!;
    this.foot = dialog.querySelector('tfoot')!;
    this.source = dialog.querySelector('select')!;
    this.note = dialog.querySelector('.pt-note')!;
    const box = dialog.querySelector('input')!;
    box.checked = this.prefs.against;
    box.addEventListener('change', () => {
      this.prefs.against = box.checked;
      this.start();
    });
    this.source.addEventListener('change', () => {
      this.prefs.list = this.source.value;
      this.start();
    });
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-act=csv]')!.addEventListener('click', () => this.save());
    dialog.addEventListener('close', () => {
      this.turn++;
      this.unfollow();
      this.unfollow = () => {};
    });
    dialog.querySelector('thead')!.addEventListener('click', (e) => {
      const key = (e.target as HTMLElement).closest('button') && (e.target as HTMLElement).closest<HTMLElement>('[data-key]')!.dataset.key;
      if (key) {
        this.sortBy(key as Key);
      }
    });
    this.body.addEventListener('click', (e) => {
      const symbol = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (symbol) {
        dialog.close();
        this.opts.onSelect(symbol);
      }
    });
  }

  open(list?: string) {
    const lists = this.opts.lists();
    this.source.replaceChildren(...lists.map((l) => new Option(l.name, l.id)));
    this.prefs.list = list ?? this.prefs.list;
    if (!lists.some((l) => l.id === this.prefs.list)) {
      this.prefs.list = lists[0]?.id ?? '';
    }
    this.source.value = this.prefs.list;
    this.dialog.showModal();
    this.start();
  }

  private start() {
    write(KEYS.performance, this.prefs);
    const turn = ++this.turn;
    this.symbols = [...new Set(this.opts.lists().find((l) => l.id === this.prefs.list)?.symbols ?? [])];
    const wanted = this.prefs.against ? [...new Set([...this.symbols, BENCHMARK])] : this.symbols;
    this.unfollow();
    this.unfollow = wanted.length
      ? this.opts.tickers(wanted, (t) => {
          this.prices.set(t.symbol, t);
          this.touch(t.symbol, !this.settled.has(t.symbol));
          this.settled.add(t.symbol);
        })
      : () => {};
    const old = Date.now() - KEEP_MS;
    const missing = wanted.filter((s) => !((this.found.get(s)?.at ?? 0) > old));
    this.asked = new Set(missing);
    const coins = missing.filter((s) => parseSymbol(s).market === 'crypto');
    for (const s of missing.filter((s) => parseSymbol(s).market !== 'crypto')) {
      void this.load(s, turn);
    }
    for (let lane = 0; lane < COINS_AT_ONCE; lane++) {
      void (async () => {
        for (let s = coins.shift(); s && turn === this.turn; s = coins.shift()) {
          await this.load(s, turn);
        }
      })();
    }
    this.dialog.querySelector('.pt-scroll')!.scrollTop = 0;
    this.rows.clear();
    this.render();
  }

  private readonly settled = new Set<string>();

  private async load(symbol: string, turn: number) {
    const daily = await this.opts.daily(symbol).catch(() => null);
    const entry = { at: daily ? Date.now() : 0, stats: daily && statsOf(symbol, daily), rating: undefined as number | null | undefined };
    this.found.set(symbol, entry);
    if (turn === this.turn) {
      this.asked.delete(symbol);
      this.touch(symbol, true);
    }
    if (daily && daily.length > 1 && symbol !== BENCHMARK) {
      const { results } = await this.scan.evaluate([RATING_RULE], daily, 86_400_000, parseSymbol(symbol).market === 'us', { [RATING]: ratingScript });
      entry.rating = results[0]?.value ?? null;
      this.touch(symbol, this.prefs.key === 'rating');
    }
  }

  // Order settles while things come in and then holds still, so that a row isn't moved from under the pointer.
  private touch(symbol: string, reorders: boolean) {
    this.changed.add(symbol);
    this.sorting ||= reorders;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.dialog.open) {
        this.changed.clear();
        return;
      }
      if (this.prefs.against && this.changed.has(BENCHMARK)) {
        this.symbols.forEach((s) => this.changed.add(s));
      }
      if (this.sorting && (!this.asked.size || performance.now() - this.sortedAt > SORT_EVERY_MS)) {
        this.render();
      } else {
        this.paint();
      }
    });
  }

  private values(symbol: string): Values {
    const found = this.found.get(symbol);
    const own = valuesOf(found?.stats, this.prices.get(symbol), found?.rating);
    return this.prefs.against ? against(own, valuesOf(this.found.get(BENCHMARK)?.stats, this.prices.get(BENCHMARK), null)) : own;
  }

  private sortBy(key: Key) {
    this.prefs.dir = this.prefs.key === key ? (this.prefs.dir === 1 ? -1 : 1) : key === 'symbol' ? 1 : -1;
    this.prefs.key = key;
    write(KEYS.performance, this.prefs);
    this.render();
  }

  private row(symbol: string) {
    return `<td><button>${escapeHtml(tickerName(symbol))}</button></td>${cells(this.values(symbol))}`;
  }

  private render() {
    this.sorting = false;
    this.sortedAt = performance.now();
    const { key, dir } = this.prefs;
    const values = new Map(this.symbols.map((s) => [s, this.values(s)]));
    this.order = [...this.symbols].sort((a, b) => {
      if (key === 'symbol') {
        return dir * tickerName(a).localeCompare(tickerName(b));
      }
      const [x, y] = [values.get(a)![key], values.get(b)![key]];
      return x === null || y === null ? Number(x === null) - Number(y === null) : dir * (x - y);
    });
    for (const th of this.dialog.querySelectorAll<HTMLElement>('th[data-key]')) {
      th.setAttribute('aria-sort', th.dataset.key === key ? (dir === 1 ? 'ascending' : 'descending') : 'none');
    }
    for (const s of this.order.filter((s) => !this.rows.has(s))) {
      const tr = document.createElement('tr');
      tr.dataset.symbol = s;
      this.rows.set(s, tr);
      this.changed.add(s);
    }
    this.paint();
    this.body.replaceChildren(...this.order.map((s) => this.rows.get(s)!));
  }

  private paint() {
    for (const s of this.changed) {
      const tr = this.rows.get(s);
      if (tr) {
        const focused = tr.contains(document.activeElement);
        tr.innerHTML = this.row(s);
        if (focused) {
          tr.querySelector('button')!.focus();
        }
      }
    }
    this.changed.clear();
    this.finish(this.symbols.map((s) => this.values(s)));
  }

  private finish(all: Values[]) {
    this.foot.innerHTML = all.length > 1 ? `<tr><th scope="row">Average</th>${cells(averageOf(all))}</tr>` : '';
    const failed = this.symbols.filter((s) => !this.asked.has(s) && !this.found.get(s)?.stats);
    this.note.textContent = !this.symbols.length
      ? 'This list is empty.'
      : this.asked.size
        ? 'Loading…'
        : this.prefs.against && !this.found.get(BENCHMARK)?.stats
          ? 'The S&P 500 couldn’t be loaded. It needs US stocks connected.'
          : failed.length
            ? `Couldn’t load ${failed.slice(0, 3).map(tickerName).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}.`
            : '';
  }

  private save() {
    const text = (key: Key, v: number | null | undefined) => (v === null || v === undefined ? '' : String(Number((CHANGES.has(key) || key === 'range' || key === 'volatility' ? v * 100 : v).toPrecision(8))));
    const header = COLUMNS.map(([key, label]) => (CHANGES.has(key) || key === 'range' || key === 'volatility' ? `${label} %` : label));
    const rows = this.order.map((s) => {
      const values = this.values(s);
      return [s, ...COLUMNS.slice(1).map(([key]) => text(key, values[key]))];
    });
    download(`${this.source.selectedOptions[0]?.text ?? 'Watchlist'} performance.csv`, new Blob([toCsv(header, rows)], { type: 'text/csv' }));
  }
}

function tickerName(symbol: string) {
  const ticker = indexInfo(symbol)?.alias ?? tickerOf(symbol);
  return isPerpetual(ticker) ? `${pairOf(ticker)} perp` : ticker;
}
