import type { EarningsRelease, Fundamentals } from '../../shared/fundamentals';
import type { WireActions } from '../../shared/stocks';
import { newYorkTime } from './sessions';
import type { MarketEvent } from './types';

const day = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
const dateOf = (ymd: string) => day(Date.parse(`${ymd}T12:00:00Z`));
const money = (v: number) => {
  const abs = Math.abs(v);
  const [n, unit] = abs >= 1e9 ? [v / 1e9, 'B'] : abs >= 1e6 ? [v / 1e6, 'M'] : [v, ''];
  return `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}${unit}`;
};

function earnings({ t, quarter: q }: EarningsRelease): MarketEvent {
  const lines = [`Earnings reported ${day(t)}`];
  if (q) {
    const month = new Date(`${q.end}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    lines.push(`Quarter ending ${month}`);
    if (q.eps !== null) {
      lines.push(`EPS ${q.eps < 0 ? '−' : ''}$${Math.abs(q.eps).toFixed(2)}`);
    }
    if (q.revenue !== null) {
      lines.push(`Revenue ${money(q.revenue)}`);
    }
    if (q.netIncome !== null) {
      lines.push(`Net income ${money(q.netIncome)}`);
    }
  }
  lines.push('From SEC filings');
  return { time: t, kind: 'earnings', lines };
}

// Dividends and splits sit on their ex-date's open, so intraday charts mark the bar where the price adjusts.
export function marketEvents(f: Pick<Fundamentals, 'earnings'> | null, actions: WireActions | null): MarketEvent[] {
  const out: MarketEvent[] = (f?.earnings ?? []).map(earnings);
  for (const d of actions?.dividends ?? []) {
    out.push({
      time: newYorkTime(d.d, '09:30'),
      kind: 'dividend',
      lines: [`${d.special ? 'Special dividend' : 'Dividend'} $${d.a.toFixed(d.a < 0.1 ? 4 : 2)} per share`, `Ex-date ${dateOf(d.d)}`, ...(d.pay ? [`Paid ${dateOf(d.pay)}`] : [])],
    });
  }
  for (const s of actions?.splits ?? []) {
    const [big, small] = s.to >= s.from ? [s.to, s.from] : [s.from, s.to];
    out.push({
      time: newYorkTime(s.d, '09:30'),
      kind: 'split',
      lines: [`${s.to >= s.from ? 'Split' : 'Reverse split'} ${s.to >= s.from ? `${big}-for-${small}` : `${small}-for-${big}`}`, `Ex-date ${dateOf(s.d)}`],
    });
  }
  return out.sort((a, b) => a.time - b.time);
}
