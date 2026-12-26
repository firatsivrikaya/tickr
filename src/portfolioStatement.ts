import type { Sale, Trade } from './portfolio';

export interface StatementLine {
  trade: Trade;
  amount: number;
  cost?: number;
  gain?: number;
}

export interface Statement {
  lines: StatementLine[];
  realised: number;
  fees: number;
  net: number;
}

const yearOf = (t: number) => String(new Date(t).getFullYear());
const monthOf = (t: number) => `${yearOf(t)}-${String(new Date(t).getMonth() + 1).padStart(2, '0')}`;

export const inPeriod = (t: number, period: string) => (period.length === 4 ? yearOf(t) : monthOf(t)) === period;

export function statementPeriods(trades: Trade[]) {
  const months = [...new Set(trades.map((t) => monthOf(t.time)))].sort().reverse();
  return months.flatMap((m, i) => (m.slice(0, 4) === months[i - 1]?.slice(0, 4) ? [m] : [m.slice(0, 4), m]));
}

export function statementOf(trades: Trade[], sales: ReadonlyMap<string, Pick<Sale, 'cost' | 'gain'>>, period: string): Statement {
  const lines = trades
    .filter((t) => inPeriod(t.time, period))
    .sort((a, b) => b.time - a.time)
    .map((trade): StatementLine => {
      const amount = trade.qty * trade.price;
      const sale = sales.get(trade.id);
      return { trade, amount, ...(sale ? { cost: sale.cost, gain: sale.gain } : {}) };
    });
  const total = lines.reduce((n, l) => n + (l.gain ?? 0), 0);
  const fees = lines.reduce((n, l) => n + (l.trade.fee ?? 0), 0);
  return { lines, realised: total, fees, net: total - fees };
}
