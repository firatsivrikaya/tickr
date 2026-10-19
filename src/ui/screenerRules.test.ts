import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { barsFor, describeRule, evaluateRule, isRule } from './screenerRules';

const bars = (closes: number[]): Candle[] => closes.map((close, i) => ({ time: i, open: close, high: close, low: close, close, volume: 1 }));
const rising = bars(Array.from({ length: 60 }, (_, i) => 100 + i));
const falling = bars(Array.from({ length: 60 }, (_, i) => 200 - i));

describe('screener rules', () => {
  it('compares RSI with a level', () => {
    expect(evaluateRule({ kind: 'rsi', op: 'above', value: 70 }, rising)).toEqual({ pass: true, value: 100 });
    expect(evaluateRule({ kind: 'rsi', op: 'below', value: 30 }, falling)).toEqual({ pass: true, value: 0 });
    expect(evaluateRule({ kind: 'rsi', op: 'below', value: 30 }, rising)?.pass).toBe(false);
  });

  it('compares the price with a moving average', () => {
    const sma = evaluateRule({ kind: 'sma', op: 'above', value: 10 }, rising)!;
    expect(sma.pass).toBe(true);
    expect(sma.value).toBeCloseTo(154.5);
    expect(evaluateRule({ kind: 'ema', op: 'below', value: 10 }, falling)?.pass).toBe(true);
  });

  it('needs enough bars for a value', () => {
    expect(evaluateRule({ kind: 'sma', op: 'above', value: 100 }, rising)).toBeNull();
    expect(evaluateRule({ kind: 'rsi', op: 'above', value: 50 }, [])).toBeNull();
    expect(barsFor([{ kind: 'ema', op: 'above', value: 200 }])).toBe(1000);
    expect(barsFor([{ kind: 'rsi', op: 'above', value: 70 }])).toBe(120);
  });

  it('describes and validates rules', () => {
    expect(describeRule({ kind: 'ema', op: 'above', value: 200 })).toBe('Price above EMA 200');
    expect(describeRule({ kind: 'macd', op: 'below', value: 0 })).toBe('MACD below signal');
    expect(isRule({ kind: 'rsi', op: 'below', value: 30 })).toBe(true);
    expect(isRule({ kind: 'rsi', op: 'below', value: 300 })).toBe(false);
    expect(isRule({ kind: 'ema', op: 'sideways', value: 20 })).toBe(false);
  });
});
