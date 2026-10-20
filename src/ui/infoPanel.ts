import type { Fundamentals, Period } from '../../shared/fundamentals';
import { formatPrice, pricePrecision } from '../chart/format';
import { parseSymbol } from '../data/symbols';
import type { Ticker } from '../data/types';
import { escapeHtml } from './html';
import { formatUsd } from './screenerQuery';

export interface InfoPanelOptions {
  symbol(): string;
  // The chart's latest price, until a live one arrives.
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
}

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; data: Fundamentals };

const MARKETS: Record<string, string> = { crypto: 'Crypto', us: 'US stock', index: 'Index & macro', spread: 'Formula' };
const num = (v: number | null | undefined, fmt: (v: number) => string) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : fmt(v));
const usd = (v: number | null | undefined) => num(v, formatUsd);
const pct = (v: number | null | undefined) => num(v, (x) => `${(x * 100).toFixed(1)}%`);
const count = (v: number | null | undefined) => num(v, (x) => (x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x.toLocaleString('en-US')));
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a !== null && a !== undefined && b ? a / b : null);
// By the month a quarter ends, since fiscal quarters seldom match calendar ones.
const quarterName = (end: string) => {
  const d = new Date(`${end}T12:00:00Z`);
  return `${d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })} ’${String(d.getUTCFullYear()).slice(2)}`;
};
const monthDay = (mmdd: string) =>
  mmdd.length === 4 ? new Date(Date.UTC(2001, Number(mmdd.slice(0, 2)) - 1, Number(mmdd.slice(2)))).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—';

// What a symbol is, and for US companies, the figures from their SEC filings with market cap and P/E at the live price.
export class InfoPanel {
  private readonly root: HTMLElement;
  private readonly opts: InfoPanelOptions;
  private readonly cache = new Map<string, State>();
  private symbol = '';
  private price: number | undefined;
  private unwatch = () => {};
  private frame = 0;

  constructor(root: HTMLElement, opts: InfoPanelOptions) {
    this.root = root;
    this.opts = opts;
  }

  // Follows the active chart; cheap to call on every symbol change or tick.
  update() {
    const symbol = this.opts.symbol();
    if (symbol !== this.symbol) {
      this.symbol = symbol;
      this.price = undefined;
      this.unwatch();
      this.unwatch = this.opts.watch([symbol], (t) => {
        if (t.symbol !== this.symbol) return;
        this.price = t.price;
        this.schedule();
      });
      if (parseSymbol(symbol).market === 'us' && !this.cache.has(symbol)) void this.load(symbol);
    }
    this.schedule();
  }

  private schedule() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private async load(symbol: string) {
    this.cache.set(symbol, { status: 'loading' });
    try {
      const res = await fetch(`/api/fundamentals?symbol=${encodeURIComponent(symbol)}`);
      const body = (await res.json().catch(() => ({}))) as Fundamentals & { error?: string };
      this.cache.set(symbol, res.ok ? { status: 'ok', data: body } : { status: 'error', message: body.error ?? `The server answered ${res.status}.` });
    } catch {
      this.cache.set(symbol, { status: 'error', message: 'Fundamentals need the tickr server, which isn’t reachable.' });
    }
    if (symbol === this.symbol) this.schedule();
  }

  private render() {
    const { ticker, exchange, market } = parseSymbol(this.symbol);
    const price = this.price ?? this.opts.chartPrice();
    const head =
      `<header class="if-head"><strong>${escapeHtml(ticker)}</strong><span>${escapeHtml(exchange)} · ${MARKETS[market] ?? market}</span>` +
      (price !== undefined ? `<span class="if-price num">${formatPrice(price, pricePrecision(price))}</span>` : '') +
      '</header>';
    if (market !== 'us') {
      this.root.innerHTML = head + '<p class="if-note">Company figures come from SEC filings, so they are shown for US stocks.</p>';
      return;
    }
    const state = this.cache.get(this.symbol);
    if (!state || state.status === 'loading') {
      this.root.innerHTML = head + '<p class="if-note">Loading figures from SEC EDGAR…</p>';
      return;
    }
    if (state.status === 'error') {
      this.root.innerHTML = head + `<p class="if-note">${escapeHtml(state.message)}</p>`;
      return;
    }
    const f = state.data;
    const t = f.ttm;
    const cap = price !== undefined && f.shares ? price * f.shares : null;
    const stats: [string, string][] = [
      ['Market cap', usd(cap)],
      ['P/E (TTM)', num(t.eps && t.eps > 0 && price !== undefined ? price / t.eps : null, (x) => x.toFixed(1))],
      ['EPS (TTM)', num(t.eps, (x) => `$${x.toFixed(2)}`)],
      ['Revenue (TTM)', usd(t.revenue)],
      ['Net income (TTM)', usd(t.netIncome)],
      ['Net margin', pct(ratio(t.netIncome, t.revenue))],
      ['Gross margin', pct(ratio(t.grossProfit, t.revenue))],
      ['Operating margin', pct(ratio(t.operatingIncome, t.revenue))],
      ['Dividend yield', pct(price !== undefined && t.dividendPerShare ? t.dividendPerShare / price : null)],
      ['Shares out', count(f.shares)],
      ['Cash', usd(f.balance.cash)],
      ['Long-term debt', usd(f.balance.debt)],
      ['Equity', usd(f.balance.equity)],
      ['Fiscal year ends', monthDay(f.fiscalYearEnd)],
    ];
    this.root.innerHTML =
      head +
      `<div class="if-company"><strong>${escapeHtml(f.name)}</strong><span>${escapeHtml(f.industry)}</span></div>` +
      `<dl class="if-stats">${stats.map(([k, v]) => `<dt>${k}</dt><dd class="num">${v}</dd>`).join('')}</dl>` +
      this.quarterChart(f.quarters) +
      this.yearTable(f.years) +
      (f.filings.length
        ? `<h4>Recent filings</h4><ul class="if-filings">${f.filings
            .map((x) => `<li><a href="${escapeHtml(x.url)}" target="_blank" rel="noopener">${escapeHtml(x.form)}</a><span class="num">${escapeHtml(x.date)}</span></li>`)
            .join('')}</ul>`
        : '') +
      `<p class="if-source">From SEC EDGAR filings${f.balance.asOf ? `, balance sheet as of ${escapeHtml(f.balance.asOf)}` : ''}. TTM is the last annual report plus the quarters filed since.</p>`;
  }

  // Revenue and net income per quarter as paired bars on one scale, net losses below the line.
  private quarterChart(quarters: Period[]) {
    const shown = quarters.filter((q) => q.revenue !== null || q.netIncome !== null);
    if (shown.length < 2) return '';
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
          if (v === null) return '';
          const [a, b] = [y(Math.max(v, 0)), y(Math.min(v, 0))];
          return `<rect class="${cls}" x="${x.toFixed(1)}" y="${a.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, b - a).toFixed(1)}" rx="1.5"><title>${quarterName(q.end)}: ${usd(v)}</title></rect>`;
        };
        return (
          rect(q.revenue, cx - bw - 1, 'if-rev') +
          rect(q.netIncome, cx + 1, q.netIncome !== null && q.netIncome < 0 ? 'if-loss' : 'if-inc') +
          `<text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle">${quarterName(q.end)}</text>`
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
    if (!years.length) return '';
    return (
      '<h4>Fiscal years</h4><table class="if-years"><thead><tr><th>Year ending</th><th>Revenue</th><th>Net income</th><th>EPS</th></tr></thead><tbody>' +
      years
        .slice()
        .reverse()
        .map((y) => `<tr><td>${escapeHtml(y.end)}</td><td class="num">${usd(y.revenue)}</td><td class="num">${usd(y.netIncome)}</td><td class="num">${num(y.eps, (x) => x.toFixed(2))}</td></tr>`)
        .join('') +
      '</tbody></table>'
    );
  }
}
