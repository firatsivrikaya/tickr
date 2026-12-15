import { describe, expect, it } from 'vitest';
import type { IndicatorInstance } from './registry';
import { instanceLabel, keepSourced, linesOf, sourceOrder, withNewIds } from './sources';

const on = (uid: string, id: string, source?: string, line = 0): IndicatorInstance => ({
  uid, id, params: {}, ...(source ? { sources: { source: { uid: source, line } } } : {}),
});
const ids = (list: IndicatorInstance[]) => list.map((i) => i.uid);

describe('which indicator reads which', () => {
  it('puts each after the one it reads, whatever order they were added in', () => {
    expect(ids(sourceOrder([on('c', 'bb', 'b'), on('b', 'ema', 'a'), on('a', 'rsi'), on('d', 'sma')]))).toEqual(['a', 'd', 'b', 'c']);
  });

  it('lets go of everything that read a removed one, down the chain, and keeps the rest in order', () => {
    const list = [on('c', 'bb', 'b'), on('d', 'sma'), on('b', 'ema', 'a'), on('a', 'rsi')];
    expect(ids(keepSourced(list))).toEqual(['c', 'd', 'b', 'a']);
    expect(ids(keepSourced(list.filter((i) => i.uid !== 'a')))).toEqual(['d']);
  });

  it('keeps no indicator that reads itself, directly or round a loop', () => {
    expect(ids(keepSourced([on('a', 'ema', 'b'), on('b', 'ema', 'a'), on('c', 'ema', 'c'), on('d', 'sma')]))).toEqual(['d']);
  });

  it('copies a template with ids of its own, still reading each other', () => {
    let n = 0;
    const copy = withNewIds([on('b', 'ema', 'a'), on('a', 'rsi')], () => `new${++n}`);
    expect(copy[0].sources!.source.uid).toBe(copy[1].uid);
    expect(new Set([...ids(copy), 'a', 'b']).size).toBe(4);
    const { uid: _, ...old } = on('x', 'sma');
expect(new Set(withNewIds([old, old], () => `new${++n}`).map((i) => i.uid)).size).toBe(2);
  });

  it('names an indicator with what it reads, and the line where there are several', () => {
    const list = [on('a', 'rsi'), on('b', 'ema', 'a'), on('c', 'macd'), on('d', 'sma', 'c', 1), on('e', 'sma', 'b')];
    expect(list.map((i) => instanceLabel(list, i)).slice(1)).toEqual(['EMA 9 (RSI 14: RSI)', 'MACD 12 26 9', expect.stringMatching(/^SMA 9 \(MACD 12 26 9: \w+\)$/), 'SMA 9 (EMA 9 (RSI 14: RSI))']);
  });

  it('offers the lines an indicator draws, and none of a volume profile', () => {
    expect(linesOf(on('a', 'bb'))).toEqual([0, 1, 2]);
    expect(linesOf(on('a', 'vrvp'))).toEqual([]);
  });
});
