import type { StrategyTrade } from '../indicators/registry';

export interface SideStats {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  avgTrade: number;
  avgWin: number;
  avgLoss: number;
  largestWin: number;
  largestLoss: number;
  avgBars: number;
  avgBarsWin: number;
  avgBarsLoss: number;
  commission: number;
}

export interface MonthReturn {
  month: number;
  pct: number;
}

export interface Bin {
  from: number;
  to: number;
  count: number;
}

const profitOf = (t: StrategyTrade) => t.profit ?? 0;
const barsOf = (t: StrategyTrade) => (t.exitBar ?? t.entryBar) - t.entryBar;
const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
// Math.max(...xs) overflows the stack on a long backtest's trades.
const largest = (xs: readonly number[], from = -Infinity) => xs.reduce((m, x) => Math.max(m, x), from);
const mean = (xs: readonly number[]) => (xs.length ? sum(xs) / xs.length : NaN);

export function sideStats(trades: readonly StrategyTrade[]): SideStats {
  const wins = trades.filter((t) => profitOf(t) > 0);
  const losses = trades.filter((t) => profitOf(t) < 0);
  const grossProfit = sum(wins.map(profitOf));
  const grossLoss = -sum(losses.map(profitOf));
  const netProfit = sum(trades.map(profitOf));
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? (100 * wins.length) / trades.length : NaN,
    netProfit,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : NaN,
    avgTrade: mean(trades.map(profitOf)),
    avgWin: mean(wins.map(profitOf)),
    avgLoss: mean(losses.map((t) => -profitOf(t))),
    largestWin: wins.length ? largest(wins.map(profitOf)) : NaN,
    largestLoss: losses.length ? -largest(losses.map((t) => -profitOf(t))) : NaN,
    avgBars: mean(trades.map(barsOf)),
    avgBarsWin: mean(wins.map(barsOf)),
    avgBarsLoss: mean(losses.map(barsOf)),
    commission: sum(trades.map((t) => t.commission)),
  };
}

export function monthlyReturns(
  equity: readonly { time: number; equity: number }[],
  initial: number,
  monthOf: (t: number) => number,
): MonthReturn[] {
  const out: MonthReturn[] = [];
  let start = initial;
  for (let i = 0; i < equity.length; i++) {
    const month = monthOf(equity[i].time);
    if (i + 1 < equity.length && monthOf(equity[i + 1].time) === month) {
      continue;
    }
    const end = equity[i].equity;
    out.push({ month, pct: start > 0 ? (end / start - 1) * 100 : NaN });
    start = end;
  }
  return out;
}

// As TradingView's strategy report: monthly returns less the risk-free rate, downside deviation over every month.
export function riskRatios(months: readonly MonthReturn[], riskFreeRate: number) {
  const r = months.map((m) => m.pct / 100).filter(Number.isFinite);
  if (r.length < 2) {
    return { sharpe: NaN, sortino: NaN };
  }
  const rf = riskFreeRate / 100 / 12;
  const excess = mean(r) - rf;
  const sd = Math.sqrt(mean(r.map((x) => (x - mean(r)) ** 2)));
  const downside = Math.sqrt(mean(r.map((x) => Math.min(0, x - rf) ** 2)));
  const ratio = (d: number) => (d > 0 ? excess / d : excess > 0 ? Infinity : NaN);
  return { sharpe: ratio(sd), sortino: ratio(downside) };
}

export function drawdowns(equity: readonly { equity: number }[], initial: number) {
  let peak = initial;
  return equity.map(({ equity: e }) => {
    peak = Math.max(peak, e);
    return peak > 0 ? (e / peak - 1) * 100 : 0;
  });
}

// The lowest and highest of each of `slots` equal runs, in order, so a line of any length draws as a screen shows it.
export function outline(values: readonly number[], slots: number): [at: number, value: number][] {
  const step = values.length / slots;
  if (step <= 2) {
    return values.map((v, i) => [i, v]);
  }
  const out: [number, number][] = [];
  for (let s = 0; s < slots; s++) {
    const end = Math.min(values.length, Math.floor((s + 1) * step));
    let lo = Math.floor(s * step);
    let hi = lo;
    for (let i = lo; i < end; i++) {
      lo = values[i] < values[lo] ? i : lo;
      hi = values[i] > values[hi] ? i : hi;
    }
    for (const i of lo < hi ? [lo, hi] : [hi, lo]) {
      out.push([i, values[i]]);
    }
  }
  return out;
}

const STEPS = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100];

export function distribution(trades: readonly StrategyTrade[], maxBins = 20): Bin[] {
  const returns = trades
    .filter((t) => t.profit !== undefined && t.entryPrice * t.qty > 0)
    .map((t) => (100 * profitOf(t)) / (t.entryPrice * t.qty));
  if (!returns.length) {
    return [];
  }
  const lo = -largest(returns.map((r) => -r), 0);
  const hi = largest(returns, 0);
  const width = STEPS.find((s) => Math.ceil(hi / s) - Math.floor(lo / s) <= maxBins) ?? Math.ceil((hi - lo) / maxBins);
  const first = Math.floor(lo / width);
  const bins = Array.from({ length: Math.max(1, Math.ceil(hi / width) - first) }, (_, k) => ({
    from: (first + k) * width,
    to: (first + k + 1) * width,
    count: 0,
  }));
  for (const r of returns) {
    bins[Math.min(bins.length - 1, Math.floor(r / width) - first)].count++;
  }
  return bins;
}
