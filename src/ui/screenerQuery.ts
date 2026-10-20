import type { ScreenerRow } from '../data/screener';

export type ScreenerSortKey = 'ticker' | 'price' | 'changePct' | 'volumeUsd' | 'range' | 'rule';

export interface ScreenerQuery {
  quote: string;
  // A source list the row must belong to, such as 'gainers'; empty for any.
  list: string;
  text: string;
  minVolume: number;
  sort: ScreenerSortKey;
  dir: 1 | -1;
}

// `ruleValue` gives each row's value of the first indicator rule, for sorting by it.
export function applyQuery(rows: ScreenerRow[], q: ScreenerQuery, ruleValue: (id: string) => number = () => NaN): ScreenerRow[] {
  const text = q.text.trim().toUpperCase();
  const out = rows.filter(
    (r) =>
      (!q.quote || r.quote === q.quote) &&
      (!q.list || !!r.lists?.includes(q.list)) &&
      (!text || r.ticker.includes(text)) &&
      (q.minVolume <= 0 || r.volumeUsd >= q.minVolume),
  );
  const { sort, dir } = q;
  if (sort === 'ticker') {
    return out.sort((a, b) => dir * a.ticker.localeCompare(b.ticker));
  }
  // Missing values (a flat range, an unknown dollar volume) go last whichever way the column is sorted.
  return out.sort((a, b) => {
    const [x, y] = sort === 'rule' ? [ruleValue(a.id), ruleValue(b.id)] : [a[sort], b[sort]];
    if (Number.isNaN(x)) {
      return Number.isNaN(y) ? 0 : 1;
    }
    if (Number.isNaN(y)) {
      return -1;
    }
    return dir * (x - y) || a.ticker.localeCompare(b.ticker);
  });
}

export function formatUsd(v: number) {
  if (!Number.isFinite(v)) {
    return '—';
  }
  const abs = Math.abs(v);
  const [n, unit] = abs >= 1e9 ? [v / 1e9, 'B'] : abs >= 1e6 ? [v / 1e6, 'M'] : abs >= 1e3 ? [v / 1e3, 'K'] : [v, ''];
  return `$${n.toFixed(Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2)}${unit}`;
}
