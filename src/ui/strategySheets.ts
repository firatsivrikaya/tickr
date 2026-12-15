import type { StrategyReport } from '../indicators/registry';
import type { Cell, Sheet } from '../xlsx';
import { riskRatios, sideStats, type MonthReturn, type SideStats } from './strategyStats';

const money = (value: number): Cell => ({ value, as: 'money' });
const percent = (value: number): Cell => ({ value: value / 100, as: 'percent' });
const date = (value: number | undefined): Cell => (value === undefined ? undefined : { value, as: 'date' });

const SIDES: [label: string, value: (s: SideStats) => Cell][] = [
  ['Net profit', (s) => money(s.netProfit)],
  ['Gross profit', (s) => money(s.grossProfit)],
  ['Gross loss', (s) => money(-s.grossLoss)],
  ['Profit factor', (s) => s.profitFactor],
  ['Commission paid', (s) => money(s.commission)],
  ['Trades', (s) => s.trades],
  ['Winning', (s) => s.wins],
  ['Losing', (s) => s.losses],
  ['Win rate', (s) => percent(s.winRate)],
  ['Avg trade', (s) => money(s.avgTrade)],
  ['Avg win', (s) => money(s.avgWin)],
  ['Avg loss', (s) => money(-s.avgLoss)],
  ['Largest win', (s) => money(s.largestWin)],
  ['Largest loss', (s) => money(s.largestLoss)],
  ['Avg bars in trade', (s) => s.avgBars],
  ['Avg bars in winners', (s) => s.avgBarsWin],
  ['Avg bars in losers', (s) => s.avgBarsLoss],
];

export function reportSheets(name: string, r: StrategyReport, months: readonly MonthReturn[]): Sheet[] {
  const m = r.metrics;
  const { sharpe, sortino } = riskRatios(months, m.riskFreeRate);
  const sides = [r.trades, r.trades.filter((t) => t.direction === 1), r.trades.filter((t) => t.direction === -1)].map(sideStats);
  let total = 0;
  return [
    {
      name: 'Overview',
      widths: [26, 34],
      rows: [
        ['Strategy', name],
        ['First bar (UTC)', date(r.equity[0]?.time)],
        ['Last bar (UTC)', date(r.equity.at(-1)?.time)],
        ['Initial capital', money(m.initialCapital)],
        ['Net P/L', money(m.netProfit)],
        ['Net P/L %', percent(m.netProfitPct)],
        ['Open P/L', money(m.openProfit)],
        ['Max drawdown', money(m.maxDrawdown)],
        ['Max drawdown %', percent(m.maxDrawdownPct)],
        ['Sharpe ratio', sharpe],
        ['Sortino ratio', sortino],
        ['Buy & hold %', percent(m.buyHoldPct)],
        ['Commission paid', money(m.commission)],
      ],
    },
    {
      name: 'Performance',
      widths: [22, 16, 16, 16],
      rows: [['', 'All', 'Long', 'Short'], ...SIDES.map(([label, value]) => [label, ...sides.map(value)])],
    },
    {
      name: 'Monthly returns',
      widths: [12, 12],
      rows: [['Month', 'Return'], ...months.map(({ month, pct }) => [`${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}`, percent(pct)])],
    },
    {
      name: 'Trades',
      widths: [8, 8, 20, 14, 16, 20, 14, 16, 12, 14, 10, 14, 14],
      rows: [
        ['Trade', 'Type', 'Entry (UTC)', 'Entry price', 'Entry signal', 'Exit (UTC)', 'Exit price', 'Exit signal', 'Qty', 'Profit', 'Profit %', 'Commission', 'Cum. profit'],
        ...[...r.trades, ...r.open].map((t, i): Cell[] => {
          total += t.profit ?? 0;
          const closed = t.profit !== undefined;
          return [
            i + 1,
            t.direction === 1 ? 'Long' : 'Short',
            date(t.entryTime),
            t.entryPrice,
            t.entryComment || t.entryId,
            date(t.exitTime),
            t.exitPrice,
            closed ? t.exitComment || t.exitId : 'Open',
            t.qty,
            closed ? money(t.profit!) : undefined,
            closed ? percent((100 * t.profit!) / (t.entryPrice * t.qty)) : undefined,
            money(t.commission),
            closed ? money(total) : undefined,
          ];
        }),
      ],
    },
  ];
}
