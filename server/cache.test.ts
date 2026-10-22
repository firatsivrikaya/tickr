import { describe, expect, it } from 'vitest';
import { PromiseCache } from './cache.ts';

describe('PromiseCache', () => {
  it('shares one request until it expires', async () => {
    const clock = { now: 0 };
    const cache = new PromiseCache<number>(10, () => clock.now);
    let loads = 0;
    const load = async () => ++loads;
    expect(await Promise.all([cache.get('a', 100, load), cache.get('a', 100, load)])).toEqual([1, 1]);
    clock.now = 99;
    expect(await cache.get('a', 100, load)).toBe(1);
    clock.now = 100;
    expect(cache.peek('a')).toBeUndefined();
    expect(await cache.get('a', 100, load)).toBe(2);
  });

  it('forgets a failure so the next ask tries again', async () => {
    const cache = new PromiseCache<number>(10);
    await expect(cache.get('a', 100, () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await cache.get('a', 100, async () => 7)).toBe(7);
  });

  it('drops the oldest past its size', async () => {
    const cache = new PromiseCache<string>(2);
    for (const key of ['a', 'b', 'c']) {
      await cache.get(key, 100, async () => key);
    }
    expect(cache.peek('a')).toBeUndefined();
    expect(await cache.peek('c')).toBe('c');
  });
});
