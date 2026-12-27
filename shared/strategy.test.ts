import { describe, expect, it } from 'vitest';
import type { OptionRow } from './options.ts';
import { firstEnd, legVolatility, parseLegs, PRESETS, presetLegs, profitAt, summarize, type Leg, type PricedLeg } from './strategy.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 1);
const END = NOW + 30 * DAY;
const left = (leg: PricedLeg, at: number) => Math.max(0, leg.ends - at);
const leg = (kind: Leg['kind'], qty: number, strike: number, price: number, ends = END): PricedLeg => ({ kind, qty, strike, price, expiry: '2026-01-31', iv: 0.3, ends });
const of = (...legs: PricedLeg[]) => summarize(legs, 100, NOW, left);

describe('a strategy', () => {
  it('adds up a bull call spread', () => {
    const s = of(leg('call', 1, 100, 4), leg('call', -1, 110, 1));
    expect([s.cost, s.most, s.least]).toEqual([300, 700, -300]);
    expect(s.breakevens).toHaveLength(1);
    expect(s.breakevens[0]).toBeCloseTo(103, 6);
  });

  it('knows what has no limit', () => {
    expect(of(leg('call', 1, 100, 4))).toMatchObject({ most: null, least: -400 });
    expect(of(leg('call', -1, 100, 4))).toMatchObject({ most: 400, least: null, cost: -400 });
    expect(of(leg('put', -1, 100, 4))).toMatchObject({ most: 400, least: -9600 });
    expect(of(leg('stock', 100, 0, 100), leg('call', -1, 110, 2))).toMatchObject({ most: 1200, least: -9800, cost: 9800 });
  });

  it('finds both breakevens of an iron condor, and its odds between them', () => {
    const s = of(leg('put', 1, 85, 0.5), leg('put', -1, 90, 1.5), leg('call', -1, 110, 1.5), leg('call', 1, 115, 0.5));
    expect([s.cost, s.most, s.least]).toEqual([-200, 200, -300]);
    expect(s.breakevens.map((b) => Math.round(b * 1e6) / 1e6)).toEqual([88, 112]);
    // ln(price / 100) spreads by 0.3 × √(30 ÷ 365) = 0.08601 around −0.0037: Φ(1.3607) − Φ(−1.4432) = 0.9132 − 0.0745.
    expect(s.chance).toBeCloseTo(0.8387, 3);
    expect(s.theta).toBeGreaterThan(0);
  });

  it('values what is left of a later leg when the first one ends', () => {
    const legs = [leg('call', -1, 100, 3.43), leg('call', 1, 100, 4.85, NOW + 60 * DAY)];
    expect(firstEnd(legs)).toBe(END);
    expect(profitAt(legs, 100, END, left)).toBeCloseTo((3.43 - 4.85 + 3.43) * 100, 0);
    const s = summarize(legs, 100, NOW, left);
    expect(s.breakevens).toHaveLength(2);
    expect(s.least).toBeGreaterThan(-143);
  });

  it('starts from nothing when its volatility comes from its quote', () => {
    const side = { bid: 3.4, ask: 3.6, volume: 0, iv: 0.9 };
    const iv = legVolatility('call', side, 100, 100, 30 * DAY)!;
    expect(iv).toBeCloseTo(0.306, 2);
    expect(profitAt([{ ...leg('call', 1, 100, 3.5), iv }], 100, NOW, left)).toBeCloseTo(0, 2);
    expect(legVolatility('call', undefined, 100, 100, DAY)).toBeNull();
  });
});

describe('presets', () => {
  const rows: OptionRow[] = Array.from({ length: 21 }, (_, i) => ({ strike: 80 + i * 2 }));
  const strikes = (id: string, move = 8, of = rows) => presetLegs(id, of, '2026-01-31', 100.4, move).map((l) => [l.kind, l.qty, l.strike]);

  it('pick strikes by the expected move', () => {
    expect(strikes('iron-condor')).toEqual([['put', 1, 88], ['put', -1, 94], ['call', -1, 106], ['call', 1, 112]]);
    expect(strikes('covered-call')).toEqual([['stock', 100, 0], ['call', -1, 106]]);
    expect(strikes('straddle')).toEqual([['put', 1, 100], ['call', 1, 100]]);
  });

  it('keep strikes apart when the move is small, and stay in the chain', () => {
    expect(strikes('iron-condor', 0.1)).toEqual([['put', 1, 96], ['put', -1, 98], ['call', -1, 102], ['call', 1, 104]]);
    for (const { id } of PRESETS) {
      expect(presetLegs(id, rows.slice(9, 11), 'x', 100, 50).every((l) => l.kind === 'stock' || l.strike > 0)).toBe(true);
      expect(presetLegs(id, [], 'x', 100, 5)).toEqual([]);
    }
  });
});

describe('stored legs', () => {
  it('are read only when they make sense', () => {
    const good = { kind: 'call', qty: -2, expiry: '2026-01-31', strike: 100, price: null };
    const stock = { kind: 'stock', qty: 100, expiry: '', strike: 0, price: 5 };
    const bad = [{ ...good, qty: 0 }, { ...good, qty: 1.5 }, { ...good, expiry: 'x' }, { ...good, price: -1 }, { ...good, kind: 'x' }, null];
    expect(parseLegs([good, ...bad, stock])).toEqual([good, stock]);
    expect(parseLegs('x')).toEqual([]);
  });
});
