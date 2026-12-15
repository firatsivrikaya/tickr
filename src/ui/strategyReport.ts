import { deepBacktest, type DeepProgress, type DeepSource } from '../deepBacktest';
import { download } from '../export';
import type { StrategyReport, StrategyTrade } from '../indicators/registry';
import { DatePicker, isoDate } from './datePicker';
import { workbook } from '../xlsx';
import { escapeHtml } from './html';
import { distribution, drawdowns, monthlyReturns, outline, riskRatios, sideStats, type Bin, type MonthReturn, type SideStats } from './strategyStats';
import { reportSheets } from './strategySheets';
import { money, pct, signed, summary, tone } from './strategySummary';

export interface ReportFormat {
  price(p: number): string;
  time(t: number): string;
  // Year * 12 + month (0–11) in the chart's time zone.
  month(t: number): number;
}

type Tab = 'overview' | 'performance' | 'trades';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EQUITY_H = 130;
const DRAWDOWN_H = 50;
const GAP = 20;
const DIST_H = 130;
const TRADE_ROWS = 200;

const ratio = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : v === Infinity ? '∞' : '—');
const bars = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '—');

export class StrategyReportDialog {
  private readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private tab: Tab = 'overview';
  // `shown` is the chart's report, or a deep backtest's while one is up.
  private shown: StrategyReport | null = null;
  private onChart: StrategyReport | null = null;
  private deep: { from: string; to: string; note: string } | null = null;
  private source: DeepSource | null = null;
  private running: AbortController | null = null;
  private readonly range: HTMLElement;
  private readonly from: DatePicker;
  private readonly to: DatePicker;
  private moreTrades: (() => void) | null = null;
  private tradeRows = TRADE_ROWS;
  private name = '';
  private format: ReportFormat = {
    price: String,
    time: (t) => new Date(t).toISOString(),
    month: (t) => new Date(t).getUTCFullYear() * 12 + new Date(t).getUTCMonth(),
  };

  constructor(private readonly dialog: HTMLDialogElement) {
    this.body = dialog.querySelector('.sr-body')!;
    this.tabs = dialog.querySelector('.sr-tabs')!;
    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (!tab) {
        return;
      }
      this.tab = tab;
      this.tradeRows = TRADE_ROWS;
      this.body.scrollTop = 0;
      this.render();
    });
    this.range = document.createElement('div');
    this.range.className = 'sr-range';
    this.range.innerHTML =
      '<span class="sr-dates"><span>From</span><span>to</span><button class="btn" data-act="run">Run on these dates</button>' +
      '<button class="btn" data-act="chart" hidden>Back to the chart’s bars</button></span>' +
      '<span class="sr-progress" hidden><progress max="1"></progress><span></span><button class="btn" data-act="stop">Cancel</button></span>' +
      '<p class="sr-note" role="status"></p>';
    const max = () => isoDate(new Date());
    this.from = new DatePicker({ label: 'From', max, onChange: () => {} });
    this.to = new DatePicker({ label: 'To', max, onChange: () => {} });
    const [fromLabel, toLabel] = this.range.querySelectorAll('.sr-dates > span');
    fromLabel.after(this.from.el);
    toLabel.after(this.to.el);
    dialog.querySelector('.sr-head')!.after(this.range);
    const on = (act: string, run: () => void) => this.range.querySelector(`[data-act=${act}]`)!.addEventListener('click', run);
    on('run', () => void this.runDeep());
    on('stop', () => this.running?.abort());
    on('chart', () => this.showChart());
    dialog.addEventListener('close', () => this.running?.abort());
    this.body.addEventListener('scroll', () => {
      if (this.body.scrollTop + this.body.clientHeight > this.body.scrollHeight - 400) {
        this.moreTrades?.();
      }
    });
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-act=xlsx]')!.addEventListener('click', () => void this.downloadXlsx());
    dialog.querySelector('[data-act=csv]')!.addEventListener('click', () => this.downloadCsv());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        dialog.close();
      }
    });
  }

  open(name: string, report: StrategyReport, format: ReportFormat, source: DeepSource) {
    if (name !== this.name) {
      this.deep = null;
      this.from.value = isoDate(new Date(report.equity[0]?.time ?? Date.now()));
      this.to.value = isoDate(new Date());
    }
    this.name = name;
    this.source = source;
    this.onChart = report;
    this.format = format;
    this.dialog.querySelector('h3')!.textContent = name;
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    if (this.deep) {
      this.render();
    } else {
      this.showChart();
    }
  }

  private showChart() {
    this.deep = null;
    this.shown = this.onChart;
    this.note('');
    this.render();
  }

  private note(text: string) {
    this.range.querySelector('.sr-note')!.textContent = text;
    this.range.querySelector<HTMLElement>('[data-act=chart]')!.hidden = !this.deep;
  }

  private progress(p: DeepProgress | null) {
    const el = this.range.querySelector<HTMLElement>('.sr-progress')!;
    el.hidden = !p;
    this.range.querySelector<HTMLElement>('.sr-dates')!.hidden = !!p;
    if (p) {
      const text = { bars: 'Loading bars', busy: 'Waiting for the data source’s request limit', run: 'Running' }[p.stage];
      el.querySelector('progress')!.value = p.done;
      el.querySelector('span')!.textContent = `${text} · ${Math.floor(p.done * 100)}%`;
    }
  }

  private async runDeep() {
    const { source, name } = this;
    const [from, to] = [this.from.value, this.to.value].sort();
    if (!source || this.running) {
      return;
    }
    const run = new AbortController();
    this.running = run;
    this.note('');
    this.progress({ stage: 'bars', done: 0 });
    // Midday UTC is on the same date in every market's time zone.
    const { dayStart } = source.context.calendar!;
    const midday = (date: string, days = 0) => Date.parse(`${date}T12:00Z`) + days * 86_400_000;
    try {
      const range = { from: dayStart(midday(from)), to: dayStart(midday(to, 1)) - 1 };
      const r = await deepBacktest(source, range, (p) => this.progress(p), run.signal);
      if (name === this.name) {
        this.deep = { from, to, note: `${r.bars.toLocaleString()} bars, ${this.format.time(r.from)} to ${this.format.time(r.to)}` };
        this.shown = r.report;
        this.note(this.deep.note);
        this.render();
      }
    } catch (e) {
      this.note(run.signal.aborted ? '' : e instanceof Error ? e.message : String(e));
    } finally {
      this.running = null;
      this.progress(null);
    }
  }

  get isOpen() {
    return this.dialog.open;
  }

  update(name: string, report: StrategyReport) {
    if (!this.dialog.open || name !== this.name) {
      return;
    }
    this.onChart = report;
    if (!this.deep) {
      this.shown = report;
      this.render();
    }
  }

  private render() {
    this.moreTrades = null;
    const r = this.shown;
    if (!r) {
      return;
    }
    for (const t of this.tabs.querySelectorAll<HTMLElement>('[data-tab]')) {
      t.classList.toggle('active', t.dataset.tab === this.tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
    }
    if (this.tab === 'overview') {
      this.renderOverview(r);
    } else if (this.tab === 'performance') {
      this.renderPerformance(r);
    } else {
      this.renderTrades(r);
    }
  }

  private months(r: StrategyReport) {
    return monthlyReturns(r.equity, r.metrics.initialCapital, this.format.month);
  }

  private renderOverview(r: StrategyReport) {
    const m = r.metrics;
    const { sharpe, sortino } = riskRatios(this.months(r), m.riskFreeRate);
    const cell = (label: string, value: string, t = '', title = '') =>
      `<div class="sr-metric"${title ? ` title="${title}"` : ''}><span>${label}</span><b class="${t}">${value}</b></div>`;
    const winLoss = Number.isFinite(m.avgWin) && Number.isFinite(m.avgLoss) && m.avgLoss > 0 ? (m.avgWin / m.avgLoss).toFixed(2) : '—';
    const perMonth = `On monthly returns, less a risk-free rate of ${m.riskFreeRate}% a year; needs two months of history`;
    this.body.innerHTML =
      `<canvas class="sr-equity" height="${EQUITY_H + GAP + DRAWDOWN_H}" aria-label="Equity, with its drawdown below"></canvas>` +
      '<div class="sr-metrics">' +
      summary(m)
        .map((s) => cell(s.label, s.value, s.tone))
        .join('') +
      cell('Sharpe ratio', ratio(sharpe), '', perMonth) +
      cell('Sortino ratio', ratio(sortino), '', perMonth) +
      cell('Gross profit', money(m.grossProfit), 'up') +
      cell('Gross loss', money(-m.grossLoss), m.grossLoss > 0 ? 'down' : '') +
      cell('Open P/L', signed(m.openProfit), tone(m.openProfit)) +
      cell('Winning / losing', `${m.wins} / ${m.losses}`) +
      cell('Avg trade', signed(m.avgTrade), tone(m.avgTrade)) +
      cell('Avg win / avg loss', `${money(m.avgWin)} / ${money(-m.avgLoss)} (${winLoss})`) +
      cell('Largest win', signed(m.largestWin), tone(m.largestWin)) +
      cell('Largest loss', signed(m.largestLoss), tone(m.largestLoss)) +
      cell('Max drawdown', `${money(m.maxDrawdown)} (${Number.isFinite(m.maxDrawdownPct) ? m.maxDrawdownPct.toFixed(2) : '—'}%)`, m.maxDrawdown > 0 ? 'down' : '') +
      cell('Commission paid', money(m.commission)) +
      cell('Avg bars in trade', bars(m.avgBarsInTrade)) +
      cell('Buy & hold', pct(m.buyHoldPct), tone(m.buyHoldPct)) +
      cell('Initial capital', money(m.initialCapital)) +
      (r.magnifiedFrom === undefined
        ? ''
        : cell('Bar magnifier', r.magnifiedFrom === null ? 'Smaller bars not loaded' : `From ${escapeHtml(this.format.time(r.magnifiedFrom))}`)) +
      '</div>';
    this.drawEquity(this.body.querySelector('canvas')!, r);
  }

  private colors() {
    const style = getComputedStyle(this.dialog);
    return {
      up: style.getPropertyValue('--up').trim() || '#26b67f',
      down: style.getPropertyValue('--down').trim() || '#ef4f5f',
      muted: style.getPropertyValue('--muted').trim() || '#8a93a3',
    };
  }

  private context(canvas: HTMLCanvasElement, height: number) {
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 560;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx?.scale(dpr, dpr);
    return ctx ? { ctx, width } : null;
  }

  private drawEquity(canvas: HTMLCanvasElement, r: StrategyReport) {
    const points = r.equity;
    const c = this.context(canvas, EQUITY_H + GAP + DRAWDOWN_H);
    if (!c || points.length < 2) {
      return;
    }
    const { ctx, width } = c;
    const { up, down, muted } = this.colors();
    const initial = r.metrics.initialCapital;
    let lo = initial;
    let hi = initial;
    for (const p of points) {
      lo = Math.min(lo, p.equity);
      hi = Math.max(hi, p.equity);
    }
    const pad = (hi - lo) * 0.08 || 1;
    const y = (v: number) => 6 + ((hi + pad - v) / (hi - lo + 2 * pad)) * (EQUITY_H - 12);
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
    for (const [i, v] of outline(points.map((p) => p.equity), width)) {
      ctx.lineTo(x(i), y(v));
    }
    ctx.stroke();

    const dd = drawdowns(points, initial);
    const deepest = dd.reduce((m, v) => Math.min(m, v), 0);
    const top = EQUITY_H + GAP;
    const dy = (v: number) => top + (deepest < 0 ? (v / deepest) * DRAWDOWN_H : 0);
    ctx.fillStyle = down;
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(0, top);
    for (const [i, v] of outline(dd, width)) {
      ctx.lineTo(x(i), dy(v));
    }
    ctx.lineTo(width, top);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = muted;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Drawdown${deepest < 0 ? ` · deepest ${deepest.toFixed(2)}%` : ''}`, 0, top - 3);
  }

  private renderPerformance(r: StrategyReport) {
    const all = sideStats(r.trades);
    const long = sideStats(r.trades.filter((t) => t.direction === 1));
    const short = sideStats(r.trades.filter((t) => t.direction === -1));
    const row = (label: string, value: (s: SideStats) => string, toneOf?: (s: SideStats) => number) =>
      `<tr><td>${label}</td>${[all, long, short].map((s) => `<td class="${toneOf ? tone(toneOf(s)) : ''}">${value(s)}</td>`).join('')}</tr>`;
    const months = this.months(r);
    const bins = distribution(r.trades);
    this.body.innerHTML =
      '<div class="sr-table sr-grid"><table><thead><tr><th></th><th>All</th><th>Long</th><th>Short</th></tr></thead><tbody>' +
      row('Net profit', (s) => signed(s.netProfit), (s) => s.netProfit) +
      row('Gross profit', (s) => money(s.grossProfit)) +
      row('Gross loss', (s) => money(-s.grossLoss)) +
      row('Profit factor', (s) => ratio(s.profitFactor)) +
      row('Commission paid', (s) => money(s.commission)) +
      row('Trades', (s) => String(s.trades)) +
      row('Winning / losing', (s) => `${s.wins} / ${s.losses}`) +
      row('Win rate', (s) => (Number.isFinite(s.winRate) ? `${s.winRate.toFixed(1)}%` : '—')) +
      row('Avg trade', (s) => signed(s.avgTrade), (s) => s.avgTrade) +
      row('Avg win', (s) => money(s.avgWin)) +
      row('Avg loss', (s) => money(-s.avgLoss)) +
      row('Avg win / avg loss', (s) => ratio(s.avgWin / s.avgLoss)) +
      row('Largest win', (s) => signed(s.largestWin), (s) => s.largestWin) +
      row('Largest loss', (s) => signed(s.largestLoss), (s) => s.largestLoss) +
      row('Avg bars in trade', (s) => bars(s.avgBars)) +
      row('Avg bars in winners', (s) => bars(s.avgBarsWin)) +
      row('Avg bars in losers', (s) => bars(s.avgBarsLoss)) +
      '</tbody></table></div>' +
      '<h4 class="sr-section">Monthly returns</h4>' +
      (months.length ? this.monthTable(months) : '<p class="sr-empty">No closed months yet.</p>') +
      '<h4 class="sr-section">Trade returns</h4>' +
      (bins.length
        ? `<canvas class="sr-dist" height="${DIST_H}" aria-label="Number of closed trades by return on their entry value"></canvas>`
        : '<p class="sr-empty">No closed trades yet.</p>');
    const monthly = this.body.querySelector('.sr-months');
    if (monthly) {
      monthly.scrollLeft = monthly.scrollWidth;
    }
    const canvas = this.body.querySelector<HTMLCanvasElement>('.sr-dist');
    if (canvas) {
      this.drawDistribution(canvas, bins);
    }
  }

  private monthTable(months: readonly MonthReturn[]) {
    const byYear = new Map<number, (number | undefined)[]>();
    for (const m of months) {
      const year = Math.floor(m.month / 12);
      const row = byYear.get(year) ?? Array<number | undefined>(12).fill(undefined);
      row[m.month % 12] = m.pct;
      byYear.set(year, row);
    }
    const cell = (v: number | undefined) => (v === undefined ? '<td></td>' : `<td class="${tone(v)}">${pct(v)}</td>`);
    const compound = (row: (number | undefined)[]) => (row.reduce<number>((g, v) => g * (1 + (v ?? 0) / 100), 1) - 1) * 100;
    return (
      '<div class="sr-table sr-grid sr-months"><table><thead><tr><th></th>' +
      MONTHS.map((m) => `<th>${m}</th>`).join('') +
      '<th>Year</th></tr></thead><tbody>' +
      [...byYear]
        .sort((a, b) => b[0] - a[0])
        .map(([year, row]) => `<tr><td>${year}</td>${row.map(cell).join('')}${cell(compound(row))}</tr>`)
        .join('') +
      '</tbody></table></div>'
    );
  }

  private drawDistribution(canvas: HTMLCanvasElement, bins: readonly Bin[]) {
    const c = this.context(canvas, DIST_H);
    if (!c) {
      return;
    }
    const { ctx, width } = c;
    const { up, down, muted } = this.colors();
    const label = 16;
    const plot = DIST_H - label - 14;
    const most = Math.max(...bins.map((b) => b.count));
    const slot = width / bins.length;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    bins.forEach((b, i) => {
      if (!b.count) {
        return;
      }
      const h = Math.max(2, (b.count / most) * plot);
      ctx.fillStyle = b.from >= 0 ? up : down;
      ctx.fillRect(i * slot + 1, 14 + plot - h, Math.max(1, slot - 2), h);
      if (slot >= 18) {
        ctx.fillStyle = muted;
        ctx.fillText(String(b.count), i * slot + slot / 2, 14 + plot - h - 2);
      }
    });
    ctx.fillStyle = muted;
    ctx.fillRect(0, 14 + plot, width, 1);
    ctx.textBaseline = 'top';
    const edge = (v: number, at: number, align: CanvasTextAlign) => {
      ctx.textAlign = align;
      ctx.fillText(`${Number(v.toFixed(2))}%`, at, 14 + plot + 3);
    };
    edge(bins[0].from, 0, 'left');
    edge(bins[bins.length - 1].to, width, 'right');
    const zero = bins.findIndex((b) => b.from === 0);
    if (zero > 0 && zero * slot > 40 && width - zero * slot > 40) {
      edge(0, zero * slot, 'center');
    }
  }

  private renderTrades(r: StrategyReport) {
    const { price, time } = this.format;
    let cum = 0;
    const row = (t: StrategyTrade, number: string) => {
      const closed = t.exitTime !== undefined;
      const profit = t.profit ?? NaN;
      cum += t.profit ?? 0;
      return (
        `<tr><td>${number}</td><td class="${t.direction === 1 ? 'up' : 'down'}">${t.direction === 1 ? 'Long' : 'Short'}</td>` +
        `<td>${escapeHtml(time(t.entryTime))}<small>${escapeHtml(t.entryComment || t.entryId)}</small></td><td>${price(t.entryPrice)}</td>` +
        `<td>${t.exitTime === undefined ? '—' : escapeHtml(time(t.exitTime))}<small>${escapeHtml(t.exitComment || t.exitId || '')}</small></td>` +
        `<td>${t.exitPrice === undefined ? '—' : price(t.exitPrice)}</td><td>${Number(t.qty.toPrecision(6))}</td>` +
        `<td class="${tone(profit)}">${closed ? signed(profit) : '—'}<small>${closed ? pct((100 * profit) / (t.entryPrice * t.qty)) : ''}</small></td>` +
        `<td>${closed ? signed(cum) : ''}</td></tr>`
      );
    };
    const total = r.trades.length + r.open.length;
    if (total === 0) {
      this.body.innerHTML = `<p class="sr-empty">${
        this.deep ? 'No trades on these dates.' : 'No trades yet on the loaded bars. Run it on earlier dates above, or scroll the chart back.'
      }</p>`;
      return;
    }
    this.body.innerHTML =
      '<div class="sr-table"><table><thead><tr><th>#</th><th>Type</th><th>Entry</th><th>Price</th><th>Exit</th><th>Price</th>' +
      '<th>Qty</th><th>Profit</th><th>Cum. profit</th></tr></thead><tbody></tbody></table></div>';
    const table = this.body.querySelector('tbody')!;
    let at = 0;
    const show = (until: number) => {
      let html = '';
      for (; at < Math.min(total, until); at++) {
        const open = at - r.trades.length;
        html += open < 0 ? row(r.trades[at], String(at + 1)) : row(r.open[open], 'Open');
      }
      table.insertAdjacentHTML('beforeend', html);
      this.tradeRows = Math.max(TRADE_ROWS, at);
    };
    show(this.tradeRows);
    this.moreTrades = () => show(at + TRADE_ROWS);
  }

  private fileName() {
    const range = this.deep ? `-${this.deep.from}-${this.deep.to}` : '';
    return this.name.replace(/[^\w-]+/g, '_') + range;
  }

  private async downloadXlsx() {
    const r = this.shown;
    if (r) {
      const file = `${this.fileName()}-report.xlsx`;
      download(file, await workbook(reportSheets(this.name, r, this.months(r))));
    }
  }

  private downloadCsv() {
    const r = this.shown;
    if (!r) {
      return;
    }
    const iso = (t?: number) => (t === undefined ? '' : new Date(t).toISOString());
    const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [
      'trade,type,entry_time,entry_price,entry_signal,exit_time,exit_price,exit_signal,qty,profit,commission',
      ...r.trades.map((t, i) =>
        [i + 1, t.direction === 1 ? 'long' : 'short', iso(t.entryTime), t.entryPrice, quote(t.entryId), iso(t.exitTime), t.exitPrice ?? '', quote(t.exitId ?? ''), t.qty, t.profit ?? '', t.commission].join(','),
      ),
    ];
    download(`${this.fileName()}-trades.csv`, new Blob([lines.join('\n')], { type: 'text/csv' }));
  }
}
