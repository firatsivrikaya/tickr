import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { barsFor, describeRule, evaluateRule, readRule, ruleFor, ruleIndicators, shownLabel } from './screenerRules';

const bars = (closes: number[]): Candle[] => closes.map((close, i) => ({ time: i, open: close, high: close, low: close, close, volume: 1 }));
const rising = bars(Array.from({ length: 60 }, (_, i) => 100 + i));
const falling = bars(Array.from({ length: 60 }, (_, i) => 200 - i));
const price = { kind: 'price' } as const;
const plot = (n: number) => ({ kind: 'plot', plot: n }) as const;
const value = (v: number) => ({ kind: 'value', value: v }) as const;

describe('screener rules', () => {
  it('compares an output with a level', () => {
    expect(evaluateRule(ruleFor('rsi', {}, plot(0), 'above', value(70)), rising)).toEqual({ pass: true, value: 100 });
    expect(evaluateRule(ruleFor('rsi', {}, plot(0), 'below', value(30)), falling)).toEqual({ pass: true, value: 0 });
    expect(evaluateRule(ruleFor('rsi', {}, plot(0), 'below', value(30)), rising)?.pass).toBe(false);
  });

  it('compares the price with an output, and shows the output', () => {
    const sma = evaluateRule(ruleFor('sma', { length: 10 }, price, 'above', plot(0)), rising)!;
    expect(sma.pass).toBe(true);
    expect(sma.value).toBeCloseTo(154.5);
    expect(evaluateRule(ruleFor('ema', { length: 10 }, price, 'below', plot(0)), falling)?.pass).toBe(true);
  });

  it('compares two outputs of one indicator', () => {
    const upper = evaluateRule(ruleFor('bb', {}, plot(0), 'above', plot(2)), rising)!;
    expect(upper.pass).toBe(true);
    expect(evaluateRule(ruleFor('macd', {}, plot(1), 'above', plot(2)), bars(Array.from({ length: 80 }, (_, i) => 100 + i * i * 0.01)))?.pass).toBe(true);
  });

  it('finds crosses between the last two bars', () => {
    const v = bars([...Array.from({ length: 30 }, () => 100), 90, 110]);
    const above = ruleFor('sma', { length: 5 }, price, 'crosses-above', plot(0));
    expect(evaluateRule(above, v)?.pass).toBe(true);
    expect(evaluateRule(above, v.slice(0, -1))?.pass).toBe(false);
    expect(evaluateRule(ruleFor('sma', { length: 5 }, price, 'crosses-below', plot(0)), v.slice(0, -1))?.pass).toBe(true);
  });

  it('needs enough bars for a value', () => {
    expect(evaluateRule(ruleFor('sma', { length: 100 }, price, 'above', plot(0)), rising)).toBeNull();
    expect(evaluateRule(ruleFor('rsi', {}, plot(0), 'above', value(50)), [])).toBeNull();
    expect(barsFor([ruleFor('ema', { length: 200 }, price, 'above', plot(0))])).toBe(1000);
    expect(barsFor([ruleFor('rsi', {}, plot(0), 'above', value(70))])).toBe(120);
    expect(barsFor([ruleFor('bb', {}, price, 'above', plot(0))])).toBe(120);
  });

  it('describes rules and names the column after the output', () => {
    expect(describeRule(ruleFor('ema', { length: 200 }, price, 'above', plot(0)))).toBe('Price above EMA 200');
    expect(describeRule(ruleFor('macd', {}, plot(1), 'crosses-above', plot(2)))).toBe('MACD 12 26 9 crosses above MACD 12 26 9 Signal');
    expect(describeRule(ruleFor('dmi', {}, plot(0), 'above', value(25)))).toBe('DMI 14 ADX above 25');
    expect(shownLabel(ruleFor('dmi', {}, plot(0), 'above', value(25)))).toBe('ADX');
    expect(shownLabel(ruleFor('bb', {}, price, 'below', plot(2)))).toBe('Lower');
  });

  it('reads saved rules, older ones included, and refuses broken ones', () => {
    expect(readRule({ kind: 'ema', op: 'above', value: 200 })).toEqual(ruleFor('ema', { length: 200 }, price, 'above', plot(0)));
    expect(readRule({ kind: 'macd', op: 'below', value: 0 })).toEqual(ruleFor('macd', {}, plot(1), 'below', plot(2)));
    const rule = ruleFor('stoch', { length: 21 }, plot(1), 'crosses-below', value(80));
    expect(readRule(JSON.parse(JSON.stringify(rule)))).toEqual(rule);
    expect(readRule({ ...rule, params: { length: 5000 } })!.params.length).toBe(1000);
    expect(readRule({ ...rule, left: plot(7) })).toBeNull();
    expect(readRule({ ...rule, left: value(3) })).toBeNull();
    expect(readRule({ ...rule, op: 'sideways' })).toBeNull();
    expect(readRule({ ...rule, id: 'vrvp' })).toBeNull();
    expect(readRule({ kind: 'ema', op: 'sideways', value: 20 })).toBeNull();
  });

  it('offers every built-in indicator with plain outputs', () => {
    const ids = ruleIndicators().map((d) => d.id);
    expect(ids).toContain('ichimoku');
    expect(ids).not.toContain('vrvp');
    expect(ids).not.toContain('funding');
    expect(ids).not.toContain('swings');
  });
});
