import type { OptionOutlook, OptionRow, OptionSide } from '../../shared/options';
import { daysTo, expectedPoints, strikeTotal, type ProfileMetric } from '../chart/optionsLayer';
import { dateText } from '../../shared/localeText';

const COUNT = new Intl.NumberFormat('en-US');
const fixed = (digits: number) => (v: number) => v.toFixed(digits);
const percent = (v: number) => `${(v * 100).toFixed(1)}%`;
export const shortDay = (day: string, year = false) =>
  dateText(new Date(`${day}T12:00:00Z`), 'en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });

const COLUMNS: [key: Exclude<keyof OptionSide, 'computed'>, label: string, title: string, format: (v: number) => string][] = [
  ['openInterest', 'OI', 'Open interest: contracts outstanding', COUNT.format],
  ['volume', 'Volume', 'Contracts traded this session', COUNT.format],
  ['vega', 'Vega', 'Price change for one point of implied volatility', fixed(3)],
  ['theta', 'Theta', 'Price change for a day passing', fixed(3)],
  ['gamma', 'Gamma', 'Delta’s change for a $1 move', fixed(4)],
  ['delta', 'Delta', 'Price change for a $1 move', fixed(2)],
  ['iv', 'IV', 'Implied volatility', percent],
  ['last', 'Last', 'Latest trade, 15 minutes late', fixed(2)],
  ['bid', 'Bid', 'Indicative bid', fixed(2)],
  ['ask', 'Ask', 'Indicative ask', fixed(2)],
];
const PHONE_COLUMNS = (['bid', 'ask', 'last', 'iv', 'delta', 'volume', 'openInterest', 'theta', 'gamma', 'vega'] as const).map(
  (key) => COLUMNS.find((c) => c[0] === key)!,
);

const WORKED_OUT = new Set<keyof OptionSide>(['iv', 'delta', 'gamma', 'theta', 'vega']);
const DASH = '<span class="op-none">—</span>';

// A click on a price adds it to the strategy: the ask is what you buy at, the bid what you sell at.
const PICKS: Partial<Record<keyof OptionSide, [way: string, title: string]>> = {
  bid: ['sell', 'Click to sell it in your strategy'],
  ask: ['buy', 'Click to buy it in your strategy'],
};

function cell(side: OptionSide | undefined, [key, , , format]: (typeof COLUMNS)[number], money: boolean, of: string) {
  const value = side?.[key];
  const own = side?.computed && WORKED_OUT.has(key);
  const pick = value === undefined ? undefined : PICKS[key];
  const title = pick ? pick[1] : own ? 'Worked out by tickr from the quote' : key === 'last' && side?.lastAt ? `Traded ${new Date(side.lastAt).toLocaleString()}` : '';
  return `<td class="${money ? 'op-itm' : ''}${own ? ' op-own' : ''}${pick ? ' op-pick' : ''}"${pick ? ` data-pick="${of}|${pick[0]}"` : ''}${title ? ` title="${title}"` : ''}>${value === undefined ? DASH : format(value)}</td>`;
}

const heads = (columns: typeof COLUMNS) => columns.map(([, label, title]) => `<th title="${title}">${label}</th>`).join('');

// The price at which the options expiring together would pay out the least, from their open interest.
export function maxPain(rows: readonly OptionRow[]): number | null {
  let least = Infinity;
  let at: number | null = null;
  for (const { strike } of rows) {
    let paid = 0;
    for (const r of rows) {
      paid += (r.call?.openInterest ?? 0) * Math.max(0, strike - r.strike) + (r.put?.openInterest ?? 0) * Math.max(0, r.strike - strike);
    }
    if (paid < least) {
      least = paid;
      at = strike;
    }
  }
  return rows.some((r) => r.call?.openInterest || r.put?.openInterest) ? at : null;
}

export function interestSummary(rows: readonly OptionRow[], price: number | undefined) {
  const pain = maxPain(rows);
  if (pain === null) {
    return '';
  }
  const calls = rows.reduce((sum, r) => sum + (r.call?.openInterest ?? 0), 0);
  const puts = rows.reduce((sum, r) => sum + (r.put?.openInterest ?? 0), 0);
  const away = price ? pain / price - 1 : null;
  const gap = away === null ? '' : ` (${away < 0 ? '−' : '+'}${percent(Math.abs(away))} from the price)`;
  return (
    `<p class="op-about"><span title="The price at which these options would pay their holders the least, from open interest">Max pain <b>${pain.toFixed(2)}</b>${gap}</span>` +
    `${calls ? ` · Put/call open interest <b>${(puts / calls).toFixed(2)}</b>` : ''}</p>`
  );
}

export function rowsNear(rows: OptionRow[], price: number | undefined, each: number) {
  if (!each || price === undefined) {
    return rows;
  }
  const above = rows.findIndex((r) => r.strike > price);
  const middle = above < 0 ? rows.length : above;
  return rows.slice(Math.max(0, middle - each), middle + each);
}

export function chainTable(rows: OptionRow[], price: number | undefined, only: 'call' | 'put' | null, pain: number | null = null) {
  const span = only ? PHONE_COLUMNS.length + 1 : COLUMNS.length * 2 + 1;
  const right = [...COLUMNS].reverse();
  [right[0], right[1]] = [right[1], right[0]];
  const head = only
    ? `<tr><th class="op-strike">Strike</th>${heads(PHONE_COLUMNS)}</tr>`
    : `<tr class="op-sides"><th colspan="${COLUMNS.length}">Calls</th><th></th><th colspan="${COLUMNS.length}">Puts</th></tr>` +
      `<tr>${heads(COLUMNS)}<th class="op-strike">Strike</th>${heads(right)}</tr>`;
  let marked = price === undefined;
  let body = '';
  for (const row of rows) {
    if (!marked && row.strike > price!) {
      body += `<tr class="op-price"><td colspan="${span}"><span>${price!.toFixed(2)}</span></td></tr>`;
      marked = true;
    }
    const callIn = price !== undefined && row.strike < price;
    const putIn = price !== undefined && row.strike > price;
    const strike = `<th scope="row" class="op-strike${row.strike === pain ? ' op-pain" title="Max pain' : ''}">${row.strike}</th>`;
    body += only
      ? `<tr>${strike}${PHONE_COLUMNS.map((c) => cell(row[only], c, only === 'call' ? callIn : putIn, `${only}|${row.strike}`)).join('')}</tr>`
      : `<tr>${COLUMNS.map((c) => cell(row.call, c, callIn, `call|${row.strike}`)).join('')}${strike}${right.map((c) => cell(row.put, c, putIn, `put|${row.strike}`)).join('')}</tr>`;
  }
  return `<table class="op-table"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

export function moveTable(outlook: OptionOutlook, price: number, deviations: number, now = Date.now()) {
  const rows = expectedPoints(outlook, price, deviations, now).map(
    (p) =>
      `<tr><th scope="row">${shortDay(p.expiry, true)}</th><td>${daysTo(p.expiry, now)}</td><td>${(price - p.move).toFixed(2)}</td><td>${(price + p.move).toFixed(2)}</td>` +
      `<td>±${p.move.toFixed(2)}</td><td>±${percent(p.share)}</td><td${p.computed ? ' class="op-own"' : ''}>${percent(p.iv)}</td></tr>`,
  );
  return (
    '<table class="op-table op-moves"><thead><tr><th>Expires</th><th>Days</th><th>Low</th><th>High</th><th>Move</th><th>Move %</th>' +
    `<th title="Implied volatility at the strike nearest the price">IV</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
  );
}

export function strikesTable(outlook: OptionOutlook, price: number, metric: ProfileMetric) {
  const most = Math.max(1, ...outlook.strikes.flatMap((s) => strikeTotal(s, metric)));
  const bar = (v: number, side: string) =>
    `<td class="op-bar ${side}"><span style="width:${((v / most) * 100).toFixed(1)}%"></span><b>${COUNT.format(v)}</b></td>`;
  let marked = false;
  let body = '';
  for (const s of [...outlook.strikes].reverse()) {
    if (!marked && s.strike < price) {
      body += `<tr class="op-price"><td colspan="3"><span>${price.toFixed(2)}</span></td></tr>`;
      marked = true;
    }
    const [calls, puts] = strikeTotal(s, metric);
    body += `<tr>${bar(calls, 'call')}<th scope="row" class="op-strike">${s.strike}</th>${bar(puts, 'put')}</tr>`;
  }
  return `<table class="op-table op-strikes"><thead><tr><th>Calls</th><th>Strike</th><th>Puts</th></tr></thead><tbody>${body}</tbody></table>`;
}
