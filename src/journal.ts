import { tickerOf } from './data/symbols';
import { lotsOf, salesOf, type Sale, type Trade } from '../shared/portfolio';
import { MAX_TAG, MAX_TAGS } from '../shared/trades';
import { inPeriod } from './portfolioStatement';

export interface Exit {
  trade: Trade;
  sale: Sale;
  // The buys whose shares were sold.
  buys: Trade[];
  net: number;
  pct: number | null;
  tags: string[];
}

export interface Results {
  count: number;
  net: number;
  winRate: number;
  average: number;
  averageWin: number;
  averageLoss: number;
  profitFactor: number;
  daysWon: number;
  daysLost: number;
}

export interface Group {
  name: string;
  results: Results;
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: readonly number[]) => (values.length ? sum(values) / values.length : NaN);

// `trades` as they were written and `shares` the same trades in today's shares, newest first.
export function exitsOf(trades: readonly Trade[], shares: Trade[], period: string | null): Exit[] {
  const byId = new Map(trades.map((t) => [t.id, t]));
  const out: Exit[] = [];
  for (const [id, sale] of salesOf(shares)) {
    const trade = byId.get(id);
    if (!trade || sale.qty <= 0 || (period && !inPeriod(trade.time, period))) {
      continue;
    }
    const buys = sale.buys.flatMap((b) => byId.get(b) ?? []);
    const net = sale.gain - sale.fees;
    const tags = [...new Set([...buys, trade].flatMap((t) => t.tags ?? []))];
    out.push({ trade, sale, buys, net, pct: sale.cost > 0 ? (net / sale.cost) * 100 : null, tags });
  }
  return out.sort((a, b) => b.trade.time - a.trade.time);
}

export function openBuys(trades: readonly Trade[], shares: Trade[]): Trade[] {
  const open = new Set([...lotsOf(shares).values()].flatMap((lots) => lots.map((l) => l.id)));
  return trades.filter((t) => open.has(t.id)).sort((a, b) => b.time - a.time);
}

export function resultsOf(exits: readonly Exit[]): Results {
  const won = exits.filter((e) => e.net > 0);
  const lost = exits.filter((e) => e.net < 0);
  const [gains, losses] = [sum(won.map((e) => e.net)), -sum(lost.map((e) => e.net))];
  return {
    count: exits.length,
    net: gains - losses,
    winRate: exits.length ? (won.length / exits.length) * 100 : NaN,
    average: mean(exits.map((e) => e.net)),
    averageWin: mean(won.map((e) => e.net)),
    averageLoss: mean(lost.map((e) => e.net)),
    profitFactor: losses > 0 ? gains / losses : gains > 0 ? Infinity : NaN,
    daysWon: mean(won.map((e) => e.sale.days)),
    daysLost: mean(lost.map((e) => e.sale.days)),
  };
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const HELD: [upTo: number, name: string][] = [
  [0, 'Same day'],
  [7, 'Up to a week'],
  [31, 'Up to a month'],
  [365, 'Up to a year'],
  [Infinity, 'Longer'],
];
const UNTAGGED = 'No tag';

interface Grouping {
  label: string;
  names(e: Exit): string[];
  // Names with an order of their own. Without one, the best result comes first.
  order?: string[];
}

export const GROUPINGS = {
  symbol: { label: 'Symbol', names: (e) => [tickerOf(e.trade.symbol)] },
  tag: { label: 'Tag', names: (e) => (e.tags.length ? e.tags : [UNTAGGED]) },
  weekday: { label: 'Weekday', names: (e) => [WEEKDAYS[(new Date(e.trade.time).getDay() + 6) % 7]], order: WEEKDAYS },
  held: { label: 'Time held', names: (e) => [HELD.find(([upTo]) => e.sale.days <= upTo)![1]], order: HELD.map(([, name]) => name) },
} satisfies Record<string, Grouping>;
export type GroupBy = keyof typeof GROUPINGS;

export function groupsOf(exits: readonly Exit[], by: GroupBy): Group[] {
  const { names, order }: Grouping = GROUPINGS[by];
  const found = new Map<string, Exit[]>();
  for (const e of exits) {
    for (const name of names(e)) {
      found.set(name, [...(found.get(name) ?? []), e]);
    }
  }
  const groups = [...found].map(([name, own]) => ({ name, results: resultsOf(own) }));
  return groups.sort((a, b) => (order ? order.indexOf(a.name) - order.indexOf(b.name) : b.results.net - a.results.net));
}

const ENOUGH = 5;

// What stands out, once there are enough trades to say so.
export function lessonOf(exits: readonly Exit[]): string | null {
  const won = exits.filter((e) => e.net > 0).length;
  const lost = exits.filter((e) => e.net < 0).length;
  if (won < ENOUGH || lost < ENOUGH) {
    return null;
  }
  const r = resultsOf(exits);
  const times = (a: number, b: number) => (a / b).toFixed(1);
  if (r.daysLost >= 1 && r.daysLost > r.daysWon * 1.5) {
    return r.daysWon > 0 ? `You held losing trades ${times(r.daysLost, r.daysWon)} times as long as winning ones.` : 'You sold winning trades the same day, and held losing ones longer.';
  }
  if (-r.averageLoss > r.averageWin * 1.5) {
    return `Your average loss is ${times(-r.averageLoss, r.averageWin)} times your average win.`;
  }
  return null;
}

export const tagsOf = (trades: readonly Trade[]) => [...new Set(trades.flatMap((t) => t.tags ?? []))].sort();

// Reads tags with commas between. One that is known already keeps the spelling it has.
export function readTags(text: string, known: readonly string[] = []): string[] {
  const spelled = new Map(known.map((t) => [t.toLowerCase(), t]));
  const names = text.split(',').map((t) => t.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG).trim());
  return [...new Map(names.filter(Boolean).map((t) => [t.toLowerCase(), spelled.get(t.toLowerCase()) ?? t])).values()].slice(0, MAX_TAGS);
}
