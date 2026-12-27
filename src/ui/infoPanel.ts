import type { Fund, Fundamentals, Known, Period, Scores } from '../../shared/fundamentals';
import { formatPrice, pricePrecision } from '../chart/format';
import { parseSymbol } from '../data/symbols';
import type { Candle, NewsStory, Ticker } from '../data/types';
import { beta } from '../indicators/math';
import type { Insiders } from '../../shared/insiders';
import { escapeHtml } from './html';
import { insidersHtml } from './insiders';
import { formatUsd } from './screenerQuery';
import { closeOn, performanceOf } from '../performance';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { dateText, numberText } from '../../shared/localeText';

export interface InfoPanelOptions {
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  news(symbol: string): Promise<NewsStory[]>;
  compare(): void;
  daily(symbol: string): Promise<Candle[]>;
  readNote(symbol: string): string;
  writeNote(symbol: string, note: string): void;
}

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; data: Fundamentals }
  | { status: 'fund'; data: Fund };
type Market = { beta: number | null; daily: Candle[] };
type NewsState = { at: number; status: 'loading' } | { at: number; status: 'error'; message: string } | { at: number; status: 'ok'; stories: NewsStory[] };
type InsiderState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; at: number; data: Insiders };
const VIEWS = ['overview', 'news', 'insiders'] as const;
type View = (typeof VIEWS)[number];

const BENCHMARK = 'ARCA:SPY';
const YEAR_OF_DAYS = 252;
const NEWS_FRESH_MS = 120_000;
const INSIDERS_FRESH_MS = 30 * 60_000;
const INSIDERS_AGAIN_MS = 300;
const NOTE_SAVE_MS = 400;

export function betaOf(stock: readonly Candle[], index: readonly Candle[]): number | null {
  const closes = new Map(index.map((c) => [c.time, c.close]));
  const mine: number[] = [];
  const market: number[] = [];
  for (let i = 1; i < stock.length; i++) {
    const a = closes.get(stock[i - 1].time);
    const b = closes.get(stock[i].time);
    if (a !== undefined && b !== undefined) {
      mine.push(stock[i].close / stock[i - 1].close - 1);
      market.push(b / a - 1);
    }
  }
  const n = Math.min(mine.length, YEAR_OF_DAYS);
  if (n < YEAR_OF_DAYS / 2) {
    return null;
  }
  const value = beta(mine.slice(-n), market.slice(-n), n).at(-1)!;
  return Number.isFinite(value) ? value : null;
}

function ago(t: number, now = Date.now()) {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 60) {
    return `${m}m ago`;
  }
  if (m < 48 * 60) {
    return `${Math.round(m / 60)}h ago`;
  }
  return dateText(t, 'en-US', { month: 'short', day: 'numeric' });
}

const MARKETS: Record<string, string> = { crypto: 'Crypto', us: 'US stock', index: 'Index & macro', spread: 'Formula' };
const Z_SAFE = 2.99;
const Z_DISTRESS = 1.81;
const M_FLAG = -1.78;

const num = (v: number | null | undefined, fmt: (v: number) => string) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : fmt(v));
const usd = (v: number | null | undefined) => num(v, formatUsd);
const pct = (v: number | null | undefined) => num(v, (x) => `${(x * 100).toFixed(1)}%`);
const count = (v: number | null | undefined) => num(v, (x) => (x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : numberText(x, 'en-US')));
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a !== null && a !== undefined && b ? a / b : null);
const growth = (now: number | null | undefined, before: number | null | undefined) =>
  now !== null && now !== undefined && before !== null && before !== undefined && before > 0 ? now / before - 1 : null;

function yearApart(known: Known[]): [Known | undefined, Known | undefined] {
  const now = known.at(-1);
  if (!now) {
    return [undefined, undefined];
  }
  const cutoff = Date.parse(now.filed) - 340 * 86_400_000;
  let before: Known | undefined;
  for (const k of known) {
    if (Date.parse(k.filed) <= cutoff) {
      before = k;
    }
  }
  return [now, before];
}
const quarterName = (end: string) => {
  const d = new Date(`${end}T12:00:00Z`);
  return `${dateText(d, 'en-US', { month: 'short', timeZone: 'UTC' })} ’${String(d.getUTCFullYear()).slice(2)}`;
};
const monthDay = (mmdd: string) =>
  mmdd.length === 4 ? dateText(new Date(Date.UTC(2001, Number(mmdd.slice(0, 2)) - 1, Number(mmdd.slice(2)))), 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—';

export class InfoPanel {
  private readonly top: HTMLElement;
  private readonly body: HTMLElement;
  private readonly views: HTMLElement;
  private readonly note: HTMLTextAreaElement;
  private noteTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly opts: InfoPanelOptions;
  private readonly cache = new Map<string, State>();
  private readonly news = new Map<string, NewsState>();
  private readonly markets = new Map<string, Market | 'loading'>();
  private readonly insiders = new Map<string, InsiderState>();
  private view: View = VIEWS.find((v) => v === read(KEYS.infoView)) ?? 'overview';
  // What the news and insiders views show, which prices don't change.
  private shown: NewsState | InsiderState | null = null;
  private symbol = '';
  private price: number | undefined;
  private unwatch = () => {};
  private frame = 0;
  private scoresOpen = false;

  constructor(root: HTMLElement, opts: InfoPanelOptions) {
    this.opts = opts;
    root.innerHTML =
      '<div class="if-top"></div><textarea class="if-own" rows="1" maxlength="5000" placeholder="Add a note…"></textarea><div class="if-views" role="tablist">' +
      '<button role="tab" data-view="overview">Overview</button><button role="tab" data-view="news">News</button><button role="tab" data-view="insiders">Insiders</button></div>' +
      '<div class="if-body"></div>';
    this.top = root.querySelector('.if-top')!;
    this.body = root.querySelector('.if-body')!;
    this.note = root.querySelector('.if-own')!;
    this.note.addEventListener('input', () => {
      clearTimeout(this.noteTimer);
      this.noteTimer = setTimeout(() => this.keepNote(), NOTE_SAVE_MS);
    });
    this.note.addEventListener('blur', () => this.keepNote());
    this.views = root.querySelector('.if-views')!;
    this.body.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-compare]')) {
        return this.opts.compare();
      }
      const details = (e.target as HTMLElement).closest('summary')?.parentElement as HTMLDetailsElement | undefined;
      if (details) {
        this.scoresOpen = !details.open;
      }
    });
    this.views.addEventListener('click', (e) => {
      const view = (e.target as HTMLElement).closest<HTMLElement>('[data-view]')?.dataset.view as View | undefined;
      if (!view || view === this.view) {
        return;
      }
      this.view = view;
      write(KEYS.infoView, view);
      this.shown = null;
      this.update();
    });
  }

  update() {
    const symbol = this.opts.symbol();
    if (symbol !== this.symbol) {
      this.keepNote();
      this.symbol = symbol;
      this.price = undefined;
      this.unwatch();
      this.unwatch = this.opts.watch([symbol], (t) => {
        if (t.symbol !== this.symbol) {
          return;
        }
        this.price = t.price;
        this.schedule();
      });
      if (parseSymbol(symbol).market === 'us' && !this.cache.has(symbol)) {
        void this.load(symbol);
      }
      if (!this.markets.has(symbol)) {
        void this.loadMarket(symbol);
      }
      this.shown = null;
    }
    if (this.view === 'news') {
      const news = this.news.get(symbol);
      if (!news || (news.status !== 'loading' && Date.now() - news.at > NEWS_FRESH_MS)) {
        void this.loadNews(symbol);
      }
    }
    if (this.view === 'insiders' && parseSymbol(symbol).market === 'us') {
      const known = this.insiders.get(symbol);
      if (!known || known.status === 'error' || (known.status === 'ok' && Date.now() - known.at > INSIDERS_FRESH_MS)) {
        void this.loadInsiders(symbol);
      }
    }
    this.schedule();
  }

  focusNote() {
    this.update();
    this.showNote();
    this.note.focus();
  }

  private showNote() {
    this.note.setAttribute('aria-label', `Note on ${parseSymbol(this.symbol).ticker}`);
    if (document.activeElement !== this.note) {
      this.note.value = this.opts.readNote(this.symbol);
    }
  }

  private keepNote() {
    clearTimeout(this.noteTimer);
    if (this.noteTimer === undefined) {
      return;
    }
    this.noteTimer = undefined;
    this.opts.writeNote(this.symbol, this.note.value.trim());
  }

  private schedule() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private async load(symbol: string) {
    this.cache.set(symbol, { status: 'loading' });
    const q = encodeURIComponent(symbol);
    try {
      const company = await fetch(`/api/fundamentals?symbol=${q}`);
      const res = company.status === 204 ? await fetch(`/api/funds?symbol=${q}`) : company;
      const body = (await res.json().catch(() => ({}))) as (Fundamentals | Fund) & { error?: string };
      this.cache.set(
        symbol,
        res.status === 204
          ? { status: 'error', message: 'SEC EDGAR has no company filings or fund holdings for this symbol.' }
          : !res.ok || !body.symbol
          ? { status: 'error', message: body.error ?? `The server answered ${res.status}.` }
          : res === company
            ? { status: 'ok', data: body as Fundamentals }
            : { status: 'fund', data: body as Fund },
      );
    } catch {
      this.cache.set(symbol, { status: 'error', message: 'Fundamentals need the tickr server, which isn’t reachable.' });
    }
    if (symbol === this.symbol) {
      this.schedule();
    }
  }

  private async loadMarket(symbol: string) {
    this.markets.set(symbol, 'loading');
    const benchmark = parseSymbol(symbol).market === 'us' ? this.opts.daily(BENCHMARK) : [];
    const [daily, index] = await Promise.all([this.opts.daily(symbol), benchmark]).catch(() => [[], []]);
    this.markets.set(symbol, { beta: betaOf(daily, index), daily });
    if (symbol === this.symbol) {
      this.schedule();
    }
  }

  private async loadNews(symbol: string) {
    const had = this.news.get(symbol);
    if (!had || had.status !== 'ok') {
      this.news.set(symbol, { at: Date.now(), status: 'loading' });
    }
    let next: NewsState;
    try {
      next = { at: Date.now(), status: 'ok', stories: await this.opts.news(symbol) };
    } catch (e) {
      next = had?.status === 'ok' ? { ...had, at: Date.now() } : { at: Date.now(), status: 'error', message: e instanceof Error ? e.message : 'News isn’t reachable right now.' };
    }
    this.news.set(symbol, next);
    if (symbol === this.symbol) {
      this.schedule();
    }
  }

  // The server tells what it has read so far, so this asks again until that is all.
  private async loadInsiders(symbol: string) {
    if (this.insiders.get(symbol)?.status !== 'ok') {
      this.insiders.set(symbol, { status: 'loading' });
    }
    for (let isDone = false; !isDone; ) {
      let next: InsiderState;
      try {
        const res = await fetch(`/api/insiders?symbol=${encodeURIComponent(symbol)}`);
        const body = res.status === 204 ? null : ((await res.json().catch(() => ({}))) as Insiders & { error?: string });
        next = !body
          ? { status: 'error', message: 'SEC EDGAR has no company under this symbol.' }
          : res.ok
            ? { status: 'ok', at: Date.now(), data: body }
            : { status: 'error', message: body.error ?? `The server answered ${res.status}.` };
      } catch {
        next = { status: 'error', message: 'Insider trades need the tickr server, which isn’t reachable.' };
      }
      this.insiders.set(symbol, next);
      if (symbol === this.symbol) {
        this.schedule();
      }
      isDone = next.status !== 'ok' || !next.data.left || next.data.failed || symbol !== this.symbol || this.view !== 'insiders';
      if (!isDone) {
        await new Promise((resolve) => setTimeout(resolve, INSIDERS_AGAIN_MS));
      }
    }
  }

  private renderInsiders(market: string) {
    const state = this.insiders.get(this.symbol) ?? null;
    if (state && state === this.shown) {
      return;
    }
    this.shown = state;
    const note =
      market !== 'us'
        ? 'Insider trades come from SEC filings, so they are shown for US stocks.'
        : !state || state.status === 'loading'
          ? 'Loading insider trades from SEC EDGAR…'
          : state.status === 'error'
            ? state.message
            : '';
    this.body.innerHTML = state?.status === 'ok' && !note ? insidersHtml(state.data) : `<p class="if-note">${escapeHtml(note)}</p>`;
  }

  private render() {
    const { ticker, exchange, market } = parseSymbol(this.symbol);
    const price = this.price ?? this.opts.chartPrice();
    this.top.innerHTML =
      `<header class="if-head"><strong>${escapeHtml(ticker)}</strong><span>${escapeHtml(exchange)} · ${MARKETS[market] ?? market}</span>` +
      (price !== undefined ? `<span class="if-price num">${formatPrice(price, pricePrecision(price))}</span>` : '') +
      '</header>';
    this.showNote();
    for (const b of this.views.querySelectorAll<HTMLElement>('[data-view]')) {
      const on = b.dataset.view === this.view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    if (this.view === 'news') {
      return this.renderNews(ticker);
    }
    if (this.view === 'insiders') {
      return this.renderInsiders(market);
    }
    this.body.innerHTML = this.performance() + this.overview(market);
  }

  private performance() {
    const market = this.markets.get(this.symbol);
    const price = this.price ?? this.opts.chartPrice();
    if (!market || market === 'loading' || !market.daily.length || price === undefined) {
      return '';
    }
    const { spans, low, high } = performanceOf(market.daily, price);
    const shown = (v: number) => formatPrice(v, pricePrecision(price));
    const at = high > low ? ((price - low) / (high - low)) * 100 : 50;
    return (
      `<h4>Performance</h4><dl class="if-perf">${spans
        .map(({ label, change }) => {
          const tone = change === null || change === 0 ? '' : change > 0 ? ' up' : ' down';
          const text = change === null ? '—' : `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change * 100).toFixed(1)}%`;
          return `<div><dt>${label}</dt><dd class="num${tone}">${text}</dd></div>`;
        })
        .join('')}</dl>` +
      `<h4>52-week range</h4><div class="if-range"><span class="num">${shown(low)}</span>` +
      `<span class="if-range-bar"><i style="left: ${at.toFixed(1)}%"></i></span><span class="num">${shown(high)}</span></div>`
    );
  }

  private renderNews(ticker: string) {
    const news = this.news.get(this.symbol) ?? null;
    if (news === this.shown) {
      return;
    }
    this.shown = news;
    if (!news || news.status === 'loading') {
      this.body.innerHTML = '<p class="if-note">Loading news…</p>';
      return;
    }
    if (news.status === 'error') {
      this.body.innerHTML = `<p class="if-note">${escapeHtml(news.message)}</p>`;
      return;
    }
    if (!news.stories.length) {
      this.body.innerHTML = `<p class="if-note">No recent news for ${escapeHtml(ticker)}.</p>`;
      return;
    }
    const now = Date.now();
    this.body.innerHTML =
      '<ul class="nw-list">' +
      news.stories
        .map(
          (n) =>
            `<li><a href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.headline)}</a>` +
            (n.summary ? `<p>${escapeHtml(n.summary)}</p>` : '') +
            `<span class="nw-meta">${escapeHtml(n.source)}${n.source ? ' · ' : ''}<time datetime="${new Date(n.t).toISOString()}">${ago(n.t, now)}</time>` +
            (n.symbols.length > 1 ? ` · ${escapeHtml(n.symbols.slice(0, 6).join(', '))}` : '') +
            '</span></li>',
        )
        .join('') +
      '</ul><p class="if-source">News from Benzinga through Alpaca.</p>';
  }

  private overview(market: string) {
    const price = this.price ?? this.opts.chartPrice();
    if (market !== 'us') {
      return '<p class="if-note">Company figures come from SEC filings, so they are shown for US stocks.</p>';
    }
    const state = this.cache.get(this.symbol);
    if (!state || state.status === 'loading') {
      return '<p class="if-note">Loading figures from SEC EDGAR…</p>';
    }
    if (state.status === 'error') {
      return `<p class="if-note">${escapeHtml(state.message)}</p>`;
    }
    const daily = this.markets.get(this.symbol);
    const betaText = daily === 'loading' ? '…' : num(daily?.beta, (x) => x.toFixed(2));
    if (state.status === 'fund') {
      return this.fund(state.data, price, daily === 'loading' ? undefined : daily, betaText);
    }
    const f = state.data;
    const t = f.ttm;
    const cap = price !== undefined && f.shares ? price * f.shares : null;
    const equity = f.balance.equity !== null && f.balance.equity > 0 ? f.balance.equity : null;
    const freeCash = t.operatingCashFlow !== null && t.capex !== null ? t.operatingCashFlow - t.capex : null;
    const multiple = (x: number) => x.toFixed(1);
    const [now, yearAgo] = yearApart(f.known);
    const stats: [string, string][] = [
      ['Market cap', usd(cap)],
      ['P/E (TTM)', num(t.eps && t.eps > 0 && price !== undefined ? price / t.eps : null, multiple)],
      ['P/S (TTM)', num(t.revenue && t.revenue > 0 ? ratio(cap, t.revenue) : null, multiple)],
      ['P/B', num(ratio(cap, equity), multiple)],
      ['EPS (TTM)', num(t.eps, (x) => `$${x.toFixed(2)}`)],
      ['Revenue (TTM)', usd(t.revenue)],
      ['Revenue growth (YoY)', pct(growth(now?.revenue, yearAgo?.revenue))],
      ['EPS growth (YoY)', pct(growth(now?.eps, yearAgo?.eps))],
      ['Net income (TTM)', usd(t.netIncome)],
      ['Net margin', pct(ratio(t.netIncome, t.revenue))],
      ['Gross margin', pct(ratio(t.grossProfit, t.revenue))],
      ['Operating margin', pct(ratio(t.operatingIncome, t.revenue))],
      ['Return on equity', pct(ratio(t.netIncome, equity))],
      ['Operating cash flow (TTM)', usd(t.operatingCashFlow)],
      ['Free cash flow (TTM)', usd(freeCash)],
      ['Dividend yield', pct(price !== undefined && t.dividendPerShare ? t.dividendPerShare / price : null)],
      ['Beta (1Y, vs SPY)', betaText],
      ['Shares out', count(f.shares)],
      ['Cash', usd(f.balance.cash)],
      ['Long-term debt', usd(f.balance.debt)],
      ['Debt to equity', num(ratio(f.balance.debt, equity), (x) => x.toFixed(2))],
      ['Equity', usd(f.balance.equity)],
      ['Fiscal year ends', monthDay(f.fiscalYearEnd)],
    ];
    return (
      `<div class="if-company"><strong>${escapeHtml(f.name)}</strong><span>${escapeHtml(f.industry)}</span></div>` +
      `<dl class="if-stats">${stats.map(([k, v]) => `<dt>${k}</dt><dd class="num">${v}</dd>`).join('')}</dl>` +
      this.scores(f.scores, cap) +
      this.quarterChart(f.quarters) +
      this.yearTable(f.years) +
      (f.filings.length
        ? `<h4>Recent filings</h4><ul class="if-filings">${f.filings
            .map((x) => `<li><a href="${escapeHtml(x.url)}" target="_blank" rel="noopener">${escapeHtml(x.form)}</a><span class="num">${escapeHtml(x.date)}</span></li>`)
            .join('')}</ul>`
        : '') +
      `<p class="if-source">From SEC EDGAR filings${f.balance.asOf ? `, balance sheet as of ${escapeHtml(f.balance.asOf)}` : ''}. TTM is the last annual report plus the quarters filed since.</p>`
    );
  }

  private fund(f: Fund, price: number | undefined, market: Market | undefined, betaText: string) {
    const then = market ? closeOn(market.daily, f.asOf) : undefined;
    const moved = f.pe !== null && price !== undefined && then !== undefined;
    const pe = moved ? (f.pe! * price) / then : f.pe;
    const asOf = dateText(new Date(f.asOf), 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const stats: [string, string][] = [
      ['P/E (TTM)', num(pe, (x) => x.toFixed(1))],
      ['P/E covers', `${pct(f.covered)} of the fund`],
      ['Holdings', count(f.count)],
      ['Beta (1Y, vs SPY)', betaText],
      ['Holdings as of', asOf],
    ];
    return (
      `<div class="if-company"><strong>${escapeHtml(f.name)}</strong><span>Fund</span></div>` +
      `<dl class="if-stats">${stats.map(([k, v]) => `<dt>${k}</dt><dd class="num">${v}</dd>`).join('')}</dl>` +
      `<h4>Top holdings</h4><ul class="if-holdings">${f.top
        .map((h) => `<li>${escapeHtml(h.name)}<span class="num">${(h.weight * 100).toFixed(2)}%</span></li>`)
        .join('')}</ul>` +
      `<p class="if-source">From the fund's <a href="${escapeHtml(f.url)}" target="_blank" rel="noopener">N-PORT report</a> to SEC as of ${asOf}. ` +
      `P/E is its stocks' price over their last four quarters' earnings per share, at the report's prices${moved ? ', moved with the fund since' : ''}; ` +
      'funds and foreign companies filing no US figures are left out.</p>'
    );
  }

  private scores(s: Scores | null, cap: number | null) {
    if (!s) {
      return '<h4>Financial health</h4><p class="if-note">The health scores aren’t made for banks, insurers and property companies.</p>';
    }
    const z = s.z && cap !== null ? s.z.rest + (0.6 * cap) / s.z.liabilities : null;
    const known = s.f?.filter((t) => t.pass !== null) ?? [];
    const passed = known.filter((t) => t.pass).length;
    const share = known.length ? passed / known.length : 0;
    const rows: [name: string, meaning: string, value: string, verdict: string, tone: string][] = [
      [
        'Altman Z-Score',
        'Risk of bankruptcy within two years. Above 2.99 is safe, below 1.81 is distress. Made for manufacturers, so it can be harsh on others.',
        num(z, (x) => x.toFixed(1)),
        z === null ? '' : z > Z_SAFE ? 'Safe' : z < Z_DISTRESS ? 'Distress' : 'In between',
        z === null ? '' : z > Z_SAFE ? 'up' : z < Z_DISTRESS ? 'down' : '',
      ],
      [
        'Piotroski F-Score',
        'Nine tests of whether the business got stronger over the last year. 8 or 9 is strong, 2 or less is weak.',
        known.length ? `${passed} of ${known.length}` : '—',
        !known.length ? '' : share >= 8 / 9 ? 'Strong' : share <= 2 / 9 ? 'Weak' : 'Average',
        !known.length ? '' : share >= 8 / 9 ? 'up' : share <= 2 / 9 ? 'down' : '',
      ],
      [
        'Beneish M-Score',
        'Compares the last two annual reports for patterns seen where earnings were manipulated. Above −1.78 they are there, which fast growth alone can also cause.',
        num(s.m, (x) => x.toFixed(2)),
        s.m === null ? '' : s.m > M_FLAG ? 'Worth a look' : 'Nothing unusual',
        s.m === null ? '' : s.m > M_FLAG ? 'down' : 'up',
      ],
    ];
    const year = s.year ? dateText(new Date(s.year), 'en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
    return (
      `<h4>Financial health</h4><dl class="if-scores">${rows
        .map(([name, , value, verdict, tone]) => `<div><dt>${name}</dt><dd><span class="${tone}">${verdict}</span><b class="num">${value}</b></dd></div>`)
        .join('')}</dl>` +
      `<details class="if-tests"${this.scoresOpen ? ' open' : ''}><summary>What these mean</summary>` +
      rows.map(([name, meaning]) => `<p><b>${name}</b> ${meaning}</p>`).join('') +
      (known.length
        ? `<p><b>The nine tests</b> for the year to ${year}, against the year before:</p><ul>${s
            .f!.map((t) => `<li><span>${t.name}</span><span class="${t.pass === null ? '' : t.pass ? 'up' : 'down'}">${t.pass === null ? 'No data' : t.pass ? 'Yes' : 'No'}</span></li>`)
            .join('')}</ul>`
        : '') +
      '</details>'
    );
  }

  private quarterChart(quarters: Period[]) {
    const shown = quarters.filter((q) => q.revenue !== null || q.netIncome !== null);
    if (shown.length < 2) {
      return '';
    }
    const values = shown.flatMap((q) => [q.revenue ?? 0, q.netIncome ?? 0]);
    const max = Math.max(...values, 0);
    const min = Math.min(...values, 0);
    const span = max - min || 1;
    const W = 300;
    const H = 120;
    const top = 6;
    const plot = H - 22;
    const y = (v: number) => top + ((max - v) / span) * (plot - top);
    const step = W / shown.length;
    const bw = Math.min(14, step / 3);
    const bars = shown
      .map((q, i) => {
        const cx = step * i + step / 2;
        const rect = (v: number | null, x: number, cls: string) => {
          if (v === null) {
            return '';
          }
          const [a, b] = [y(Math.max(v, 0)), y(Math.min(v, 0))];
          return `<rect class="${cls}" x="${x.toFixed(1)}" y="${a.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, b - a).toFixed(1)}"><title>${quarterName(q.end)}: ${usd(v)}</title></rect>`;
        };
        return (
          rect(q.revenue, cx - bw - 1, 'if-rev') +
          rect(q.netIncome, cx + 1, q.netIncome !== null && q.netIncome < 0 ? 'if-loss' : 'if-inc') +
          ((shown.length - i) % 2 ? `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${quarterName(q.end)}</text>` : '')
        );
      })
      .join('');
    return (
      '<h4>Quarterly revenue and net income</h4>' +
      `<svg class="if-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Quarterly revenue and net income">` +
      `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="if-zero" />${bars}</svg>` +
      '<p class="if-legend"><span class="if-key if-rev"></span>Revenue <span class="if-key if-inc"></span>Net income</p>'
    );
  }

  private yearTable(years: Period[]) {
    if (!years.length) {
      return '';
    }
    return (
      '<h4>Fiscal years</h4><table class="if-years"><thead><tr><th>Year ending</th><th>Revenue</th><th>Net income</th><th>EPS</th></tr></thead><tbody>' +
      years
        .slice()
        .reverse()
        .map((y) => `<tr><td>${escapeHtml(y.end)}</td><td class="num">${usd(y.revenue)}</td><td class="num">${usd(y.netIncome)}</td><td class="num">${num(y.eps, (x) => x.toFixed(2))}</td></tr>`)
        .join('') +
      '</tbody></table><button class="btn if-compare" data-compare>Compare with other companies…</button>'
    );
  }
}
