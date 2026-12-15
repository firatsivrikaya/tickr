// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { OptionRow } from '../../shared/options';
import { overlayOf } from '../chart/optionsLayer';
import { chainTable, moveTable, rowsNear, strikesTable } from './optionsTables';

const side = (bid: number, ask: number, iv?: number) => ({ bid, ask, volume: 0, iv });
const rows: OptionRow[] = [95, 100, 105].map((strike) => ({ strike, call: side(1, 2, 0.25), put: strike === 105 ? undefined : side(3, 4) }));
const table = (html: string) => {
  const el = document.createElement('div');
  el.innerHTML = html;
  return [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
};

describe('rowsNear', () => {
  it('keeps as many strikes below the price as above it', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ strike: i }));
    expect(rowsNear(many, 20.5, 2).map((r) => r.strike)).toEqual([19, 20, 21, 22]);
    expect(rowsNear(many, 20.5, 0)).toHaveLength(50);
    expect(rowsNear(many, 99, 2).map((r) => r.strike)).toEqual([48, 49]);
  });
});

describe('chainTable', () => {
  it('marks the price between the strikes around it', () => {
    const cells = table(chainTable(rows, 101, null));
    expect(cells.map((c) => (c.length === 1 ? c[0] : c[10]))).toEqual(['95', '100', '101.00', '105']);
  });

  it('reads bid before ask on both sides, and dashes what isn’t known', () => {
    const [low, , , high] = table(chainTable(rows, 101, null));
    expect([low.slice(8, 10), low.slice(11, 13)]).toEqual([['1.00', '2.00'], ['3.00', '4.00']]);
    expect([low[6], low[14], high[11]]).toEqual(['25.0%', '—', '—']);
  });

  it('shows one side beside its strikes on a phone', () => {
    expect(table(chainTable(rows, 101, 'put'))[0].slice(0, 3)).toEqual(['95', '3.00', '4.00']);
  });
});

describe('the outlook tables', () => {
  const now = Date.parse('2026-12-15T21:00:00Z');
  const outlook = {
    points: [{ expiry: '2026-12-24', iv: 0.365 }],
    strikes: [
      { strike: 95, callVolume: 1, putVolume: 2, callInterest: 30, putInterest: 40 },
      { strike: 105, callVolume: 5, putVolume: 6, callInterest: 70, putInterest: 80 },
    ],
    session: null,
    openInterestDay: null,
  };

  it('gives the range around the price for each expiration', () => {
    const [row] = table(moveTable(outlook, 100, 2, now));
    expect([row[0], ...row.slice(2)]).toEqual(['Dec 24, 2026', '88.54', '111.46', '±11.46', '±11.5%', '36.5%']);
  });

  it('sets a volatility tickr worked out in italics', () => {
    const own = { ...outlook, points: [{ ...outlook.points[0], computed: true as const }] };
    expect([outlook, own].map((o) => moveTable(o, 100, 2, now).includes('op-own'))).toEqual([false, true]);
  });

  it('lists strikes from the top with the chosen count', () => {
    expect(table(strikesTable(outlook, 100, 'interest'))).toEqual([['70', '105', '80'], ['100.00'], ['30', '95', '40']]);
  });
});

describe('overlayOf', () => {
  it('replaces saved settings it can’t use', () => {
    expect(overlayOf({ move: 'yes', horizon: 12, deviations: 9, metric: 'x' } as never)).toEqual({
      move: false,
      profile: false,
      metric: 'volume',
      horizon: 30,
      deviations: 1,
    });
    expect(overlayOf({ move: true, horizon: 0, deviations: 3, metric: 'interest' })).toMatchObject({ move: true, horizon: 0, deviations: 3, metric: 'interest' });
  });
});
