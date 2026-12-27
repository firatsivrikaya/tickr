import { dividendYield, loadDividends, loadEarnings, newYorkDate, stockEvents, type Dividends, type Earnings, type StockEvent } from '../data/stockCalendar';
import { parseSymbol, tickerOf } from '../data/symbols';
import type { DataFeed } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import type { WatchlistData } from '../store';
import { escapeHtml } from './html';
import { formatUsd } from './screenerQuery';
import { dateText as dayText, numberText } from '../../shared/localeText';
import './stockCalendar.css';

export interface StockCalendarOptions {
  watchlists(): WatchlistData[];
  holdings(): string[];
  price(symbol: string): number | undefined;
  tickers: DataFeed['subscribeTickers'];
  onSelect(symbol: string): void;
}

interface Saved {
  dividends: Dividends;
  earnings: Earnings;
}

const DAY = 86_400_000;
const WHEN = { before: 'before the open', during: 'during the session', after: 'after the close' };
const isStock = (symbol: string) => parseSymbol(symbol).market === 'us';
const dateText = (day: string, weekday = false) =>
  dayText(new Date(`${day}T12:00:00Z`), 'en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric', ...(weekday ? { weekday: 'short' } : {}) });
const perShare = (v: number) => `${v < 0 ? '−' : ''}$${numberText(Math.abs(v), 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

function daysAway(day: string, today: string) {
  const days = Math.round((Date.parse(day) - Date.parse(today)) / DAY);
  return days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : days > 0 ? `in ${days} days` : `${-days} days ago`;
}

export class StockCalendarDialog {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog cal-dialog' });
  private readonly list: HTMLElement;
  private readonly note: HTMLElement;
  private readonly source: HTMLSelectElement;
  private readonly kind: HTMLSelectElement;
  private dividends: Dividends = {};
  private earnings: Earnings = {};
  private readonly prices = new Map<string, number>();
  private unfollow = () => {};
  private loading = 0;
  private problems: string[] = [];
  private opened = 0;

  constructor(private readonly opts: StockCalendarOptions) {
    const saved = read<Partial<Saved>>(KEYS.stockCalendar);
    this.dividends = saved?.dividends ?? {};
    this.earnings = saved?.earnings ?? {};
    this.dialog.setAttribute('aria-labelledby', 'cal-title');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="cal-title">Earnings and dividends</h3>' +
      '<div class="cal-filters"><select data-field="source" aria-label="Stocks"></select><select data-field="kind" aria-label="Events">' +
      '<option value="">Earnings and dividends</option><option value="dividend">Dividends</option><option value="earnings">Earnings</option></select></div>' +
      '<div class="cal-list"></div><p class="cal-note" aria-live="polite"></p>' +
      '<footer class="is-footer"><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(this.dialog);
    this.list = this.dialog.querySelector('.cal-list')!;
    this.note = this.dialog.querySelector('.cal-note')!;
    this.source = this.dialog.querySelector('[data-field=source]')!;
    this.kind = this.dialog.querySelector('[data-field=kind]')!;
    this.dialog.querySelector('[data-act=close]')!.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.unfollow());
    this.dialog.addEventListener('change', () => this.render());
    this.list.addEventListener('click', (e) => {
      const symbol = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (symbol) {
        this.dialog.close();
        this.opts.onSelect(symbol);
      }
    });
  }

  open() {
    const { value } = this.source;
    this.source.replaceChildren(
      new Option('Watchlists and holdings', ''),
      new Option('Holdings', 'holdings'),
      ...this.opts.watchlists().map((l) => new Option(l.name, `list:${l.id}`)),
    );
    this.source.value = value;
    if (this.source.selectedIndex < 0) {
      this.source.selectedIndex = 0;
    }
    this.dialog.showModal();
    this.list.scrollTop = 0;
    this.followUnpriced();
    void this.load();
  }

  private followUnpriced() {
    this.unfollow();
    const unpriced = this.symbols('').filter((s) => this.opts.price(s) === undefined);
    this.unfollow = unpriced.length
      ? this.opts.tickers(unpriced, (t) => {
          const first = !this.prices.has(t.symbol);
          this.prices.set(t.symbol, t.price);
          if (first) {
            this.render();
          }
        })
      : () => {};
  }

  private symbols(source: string) {
    const lists = this.opts.watchlists();
    const from =
      source === 'holdings'
        ? this.opts.holdings()
        : source
          ? (lists.find((l) => `list:${l.id}` === source)?.symbols ?? [])
          : [...this.opts.holdings(), ...lists.flatMap((l) => l.symbols)];
    return [...new Set(from)].filter(isStock);
  }

  private async load() {
    const turn = ++this.opened;
    const symbols = this.symbols('');
    this.loading = symbols.length ? 2 : 0;
    this.problems = [];
    this.render();
    const answered = (problem: string | null) => {
      if (turn !== this.opened) {
        return;
      }
      this.loading--;
      if (problem) {
        this.problems.push(problem);
      }
      write(KEYS.stockCalendar, { dividends: pick(this.dividends, symbols), earnings: pick(this.earnings, symbols) } satisfies Saved);
      this.render();
    };
    if (!symbols.length) {
      return;
    }
    void loadDividends(symbols, (found) => {
      Object.assign(this.dividends, found);
      this.render();
    }).then((whole) => answered(whole === null ? 'Dividends need US stocks connected.' : whole ? null : 'Some dividends couldn’t be loaded.'));
    void loadEarnings(symbols, (found) => {
      Object.assign(this.earnings, found);
      this.render();
    }).then((whole) => answered(whole ? null : 'Some earnings couldn’t be loaded.'));
  }

  private render() {
    const symbols = this.symbols(this.source.value);
    const now = Date.now();
    const today = newYorkDate(now);
    const { upcoming, past } = stockEvents(symbols, this.dividends, this.earnings, now);
    const wanted = (e: StockEvent) => !this.kind.value || (this.kind.value === 'dividend' ? !!e.dividend : !!e.earnings);
    let day = '';
    const html = [...upcoming, ...past].filter(wanted).map((e) => {
      const heading = e.day === day ? '' : `<h4>${dateText(e.day, true)}<small>${daysAway(e.day, today)}</small></h4>`;
      day = e.day;
      return heading + this.row(e, now);
    });
    this.list.innerHTML = html.join('');
    const empty = !symbols.length ? 'No US stocks here.' : !html.length && !this.loading ? 'Nothing in the last three months or ahead.' : '';
    this.note.textContent = [
      empty,
      this.loading ? 'Loading…' : '',
      ...this.problems,
      this.kind.value === 'dividend' ? '' : 'Earnings are listed once reported, from SEC filings: no official source gives upcoming dates for free.',
    ]
      .filter(Boolean)
      .join(' ');
  }

  private row({ symbol, dividend, earnings }: StockEvent, now: number) {
    const parts: string[] = [];
    if (dividend) {
      const pays = dividendYield(this.dividends[symbol], this.opts.price(symbol) ?? this.prices.get(symbol) ?? NaN, now);
      parts.push(
        `${perShare(dividend.a)} per share${dividend.special ? ', special' : ''}`,
        ...(dividend.pay ? [`${dividend.pay > newYorkDate(now) ? 'pays' : 'paid'} ${dateText(dividend.pay)}`] : []),
        ...(Number.isNaN(pays) ? [] : [`yields ${pays.toFixed(2)}%`]),
      );
    } else if (earnings) {
      const q = earnings.quarter;
      parts.push(
        `${earnings.early ? 'Early figures' : 'Reported'} ${WHEN[earnings.when]}`,
        ...(q && q.eps !== null ? [`EPS ${perShare(q.eps)}`] : []),
        ...(q && q.revenue !== null ? [`revenue ${formatUsd(q.revenue)}`] : []),
      );
    }
    return (
      `<button class="cal-row" data-symbol="${escapeHtml(symbol)}"><b>${escapeHtml(tickerOf(symbol))}</b>` +
      `<span>${dividend ? 'Ex-dividend' : 'Earnings'}</span><div>${parts.join(' · ')}</div></button>`
    );
  }
}

const pick = <T>(all: Record<string, T>, symbols: string[]) => Object.fromEntries(symbols.flatMap((s) => (all[s] ? [[s, all[s]]] : [])));
