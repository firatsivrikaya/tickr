import { download } from '../export';
import type { StrategyMetrics, StrategyReport, StrategyTrade } from '../indicators/registry';
import { escapeHtml } from './html';

export interface ReportFormat {
  price(p: number): string;
  time(t: number): string;
}

type Tab = 'overview' | 'trades';

const money = (v: number) =>
  Number.isFinite(v) ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const signed = (v: number) => (Number.isFinite(v) && v > 0 ? '+' : '') + money(v);
const pct = (v: number) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : '—');
const tone = (v: number) => (!Number.isFinite(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');

export function summary(m: StrategyMetrics) {
  const pf = Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : m.profitFactor === Infinity ? '∞' : '—';
  return [
    { label: 'Net P/L', value: `${signed(m.netProfit)} (${pct(m.netProfitPct)})`, tone: tone(m.netProfit) },
    { label: 'Trades', value: String(m.trades), tone: '' },
    { label: 'Win rate', value: Number.isFinite(m.winRate) ? `${m.winRate.toFixed(1)}%` : '—', tone: '' },
    { label: 'Profit factor', value: pf, tone: '' },
    { label: 'Max drawdown', value: Number.isFinite(m.maxDrawdownPct) ? `${m.maxDrawdownPct.toFixed(2)}%` : '—', tone: m.maxDrawdown > 0 ? 'down' : '' },
  ];
}

// A strategy's backtest: its figures, equity curve and every trade.
export class StrategyReportDialog {
  private readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private tab: Tab = 'overview';
  private report: StrategyReport | null = null;
  private name = '';
  private format: ReportFormat = { price: String, time: (t) => new Date(t).toISOString() };

  constructor(private readonly dialog: HTMLDialogElement) {
    this.body = dialog.querySelector('.sr-body')!;
    this.tabs = dialog.querySelector('.sr-tabs')!;
    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (!tab) return;
      this.tab = tab;
      this.render();
    });
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-act=csv]')!.addEventListener('click', () => this.downloadCsv());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  }

  open(name: string, report: StrategyReport, format: ReportFormat) {
    this.name = name;
    this.report = report;
    this.format = format;
    this.dialog.querySelector('h3')!.textContent = name;
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  get isOpen() {
    return this.dialog.open;
  }

  // Live bars keep the open report current.
  update(name: string, report: StrategyReport) {
    if (!this.dialog.open || name !== this.name) return;
    this.report = report;
    this.render();
  }

  private render() {
    const r = this.report;
    if (!r) return;
    for (const t of this.tabs.querySelectorAll<HTMLElement>('[data-tab]')) {
      t.classList.toggle('active', t.dataset.tab === this.tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
    }
    if (this.tab === 'overview') this.renderOverview(r);
    else this.renderTrades(r);
  }

  private renderOverview(r: StrategyReport) {
    const m = r.metrics;
    const cell = (label: string, value: string, t = '') => `<div class="sr-metric"><span>${label}</span><b class="${t}">${value}</b></div>`;
    const ratio = Number.isFinite(m.avgWin) && Number.isFinite(m.avgLoss) && m.avgLoss > 0 ? (m.avgWin / m.avgLoss).toFixed(2) : '—';
    this.body.innerHTML =
      '<canvas class="sr-equity" height="150"></canvas>' +
      '<div class="sr-metrics">' +
      summary(m)
        .map((s) => cell(s.label, s.value, s.tone))
        .join('') +
      cell('Gross profit', money(m.grossProfit), 'up') +
      cell('Gross loss', money(-m.grossLoss), m.grossLoss > 0 ? 'down' : '') +
      cell('Open P/L', signed(m.openProfit), tone(m.openProfit)) +
      cell('Winning / losing', `${m.wins} / ${m.losses}`) +
      cell('Avg trade', signed(m.avgTrade), tone(m.avgTrade)) +
      cell('Avg win / avg loss', `${money(m.avgWin)} / ${money(-m.avgLoss)} (${ratio})`) +
      cell('Largest win', signed(m.largestWin), tone(m.largestWin)) +
      cell('Largest loss', signed(m.largestLoss), tone(m.largestLoss)) +
      cell('Max drawdown', `${money(m.maxDrawdown)} (${Number.isFinite(m.maxDrawdownPct) ? m.maxDrawdownPct.toFixed(2) : '—'}%)`, m.maxDrawdown > 0 ? 'down' : '') +
      cell('Commission paid', money(m.commission)) +
      cell('Avg bars in trade', Number.isFinite(m.avgBarsInTrade) ? m.avgBarsInTrade.toFixed(1) : '—') +
      cell('Buy & hold', pct(m.buyHoldPct), tone(m.buyHoldPct)) +
      cell('Initial capital', money(m.initialCapital)) +
      '</div>';
    this.drawEquity(this.body.querySelector('canvas')!, r);
  }

  private drawEquity(canvas: HTMLCanvasElement, r: StrategyReport) {
    const points = r.equity;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 560;
    const height = 150;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx || points.length < 2) return;
    ctx.scale(dpr, dpr);
    const style = getComputedStyle(this.dialog);
    const up = style.getPropertyValue('--up').trim() || '#26b67f';
    const down = style.getPropertyValue('--down').trim() || '#ef4f5f';
    const muted = style.getPropertyValue('--muted').trim() || '#8a93a3';
    const initial = r.metrics.initialCapital;
    let lo = initial;
    let hi = initial;
    for (const p of points) {
      lo = Math.min(lo, p.equity);
      hi = Math.max(hi, p.equity);
    }
    const pad = (hi - lo) * 0.08 || 1;
    const y = (v: number) => 6 + ((hi + pad - v) / (hi - lo + 2 * pad)) * (height - 12);
    const x = (i: number) => (i / (points.length - 1)) * width;
    ctx.strokeStyle = muted;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y(initial));
    ctx.lineTo(width, y(initial));
    ctx.stroke();
    ctx.setLineDash([]);
    const last = points[points.length - 1].equity;
    ctx.strokeStyle = last >= initial ? up : down;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p.equity)) : ctx.moveTo(x(i), y(p.equity))));
    ctx.stroke();
  }

  private renderTrades(r: StrategyReport) {
    const { price, time } = this.format;
    const rows = (trades: readonly StrategyTrade[], closed: boolean) => {
      let cum = 0;
      return trades
        .map((t, i) => {
          cum += t.profit ?? 0;
          const profit = t.profit ?? NaN;
          const pctOf = Number.isFinite(profit) ? (100 * profit) / (t.entryPrice * t.qty) : NaN;
          return (
            `<tr><td>${closed ? i + 1 : 'Open'}</td><td class="${t.direction === 1 ? 'up' : 'down'}">${t.direction === 1 ? 'Long' : 'Short'}</td>` +
            `<td>${escapeHtml(time(t.entryTime))}<small>${escapeHtml(t.entryComment || t.entryId)}</small></td><td>${price(t.entryPrice)}</td>` +
            `<td>${t.exitTime === undefined ? '—' : escapeHtml(time(t.exitTime))}<small>${escapeHtml(t.exitComment || t.exitId || '')}</small></td>` +
            `<td>${t.exitPrice === undefined ? '—' : price(t.exitPrice)}</td><td>${Number(t.qty.toPrecision(6))}</td>` +
            `<td class="${tone(profit)}">${closed ? signed(profit) : '—'}<small>${closed ? pct(pctOf) : ''}</small></td>` +
            `<td>${closed ? signed(cum) : ''}</td></tr>`
          );
        })
        .join('');
    };
    this.body.innerHTML =
      r.trades.length + r.open.length === 0
        ? '<p class="sr-empty">No trades yet on the loaded bars. Scroll back to load more history.</p>'
        : '<div class="sr-table"><table><thead><tr><th>#</th><th>Type</th><th>Entry</th><th>Price</th><th>Exit</th><th>Price</th>' +
          '<th>Qty</th><th>Profit</th><th>Cum. profit</th></tr></thead><tbody>' +
          rows(r.trades, true) +
          rows(r.open, false) +
          '</tbody></table></div>';
  }

  private downloadCsv() {
    const r = this.report;
    if (!r) return;
    const iso = (t?: number) => (t === undefined ? '' : new Date(t).toISOString());
    const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [
      'trade,type,entry_time,entry_price,entry_signal,exit_time,exit_price,exit_signal,qty,profit,commission',
      ...r.trades.map((t, i) =>
        [i + 1, t.direction === 1 ? 'long' : 'short', iso(t.entryTime), t.entryPrice, quote(t.entryId), iso(t.exitTime), t.exitPrice ?? '', quote(t.exitId ?? ''), t.qty, t.profit ?? '', t.commission].join(','),
      ),
    ];
    download(`${this.name.replace(/[^\w-]+/g, '_')}-trades.csv`, new Blob([lines.join('\n')], { type: 'text/csv' }));
  }
}
