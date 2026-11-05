import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from './keys';
import { onStale, onWriteFailed, read, write } from './storage';

let full = false;
let limit = Infinity;
const saved = new Map<string, string>();
const size = () => [...saved.values()].reduce((n, v) => n + v.length, 0);

beforeEach(() => {
  full = false;
  limit = Infinity;
  saved.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full || size() - (saved.get(k)?.length ?? 0) + v.length > limit) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      saved.set(k, v);
    },
    removeItem: (k: string) => void saved.delete(k),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('write', () => {
  it('keeps the app running and warns when a save fails', () => {
    const failed = vi.fn();
    onWriteFailed(failed);
    full = true;
    expect(() => write('tickr:a', 1)).not.toThrow();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(read('tickr:a')).toBeNull();
  });

  it('warns once for a setting until it saves again, and again for each other one', () => {
    const failed = vi.fn();
    onWriteFailed(failed);
    full = true;
    write('tickr:b', 1);
    write('tickr:b', 2);
    expect(failed).toHaveBeenCalledTimes(1);
    write('tickr:c', 1);
    expect(failed).toHaveBeenCalledTimes(2);
    full = false;
    write('tickr:b', 3);
    expect(read('tickr:b')).toBe(3);
    full = true;
    write('tickr:b', 4);
    expect(failed).toHaveBeenCalledTimes(3);
  });
});

describe('write', () => {
  it('drops the caches to make room for a setting, and warns only when that is not enough', () => {
    const failed = vi.fn();
    onWriteFailed(failed);
    limit = 100;
    saved.set(KEYS.watchlistPrices, 'p'.repeat(60));
    write('tickr:room', 'x'.repeat(50));
    expect(saved.has(KEYS.watchlistPrices)).toBe(false);
    expect(read('tickr:room')).toBe('x'.repeat(50));
    expect(failed).not.toHaveBeenCalled();

    write('tickr:room', 'x'.repeat(120));
    expect(failed).toHaveBeenCalledOnce();

    saved.set(KEYS.watchlistPrices, 'p'.repeat(60));
    write(KEYS.calendar, 'c'.repeat(50));
    expect(saved.has(KEYS.watchlistPrices)).toBe(true);
    expect(saved.has(KEYS.calendar)).toBe(false);
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it('leaves storage alone when nothing changed', () => {
    const setItem = vi.spyOn(localStorage, 'setItem');
    saved.set('tickr:same', '{"a":1}');
    read('tickr:same');
    write('tickr:same', { a: 1 });
    expect(setItem).not.toHaveBeenCalled();
    write('tickr:same', { a: 2 });
    expect(setItem).toHaveBeenCalledOnce();
    write('tickr:same', { a: 2 });
    expect(setItem).toHaveBeenCalledOnce();
  });
});

describe('tabs of one browser', () => {
  it("keeps another tab's change when a tab that hasn't seen it saves, and says this tab is out of date", () => {
    const stale = vi.fn();
    onStale(stale);
    const key = 'tickr:settings:v2';
    saved.set(key, JSON.stringify({ symbol: 'BTC', indicators: [{ uid: 'a', id: 'ema' }, { uid: 'b', id: 'script:supertrendstrategy' }] }));
    const mine = read<{ symbol: string; indicators: unknown[] }>(key)!;
    saved.set(key, JSON.stringify({ symbol: 'BTC', indicators: [{ uid: 'a', id: 'ema' }] }));
    write(key, { ...mine, symbol: 'ETH' });
    expect(JSON.parse(saved.get(key)!)).toEqual({ symbol: 'ETH', indicators: [{ uid: 'a', id: 'ema' }] });
    expect(stale).toHaveBeenCalledWith(key);
    write(key, { symbol: 'SOL', indicators: [{ uid: 'a', id: 'ema' }] });
    expect(stale).toHaveBeenCalledOnce();
    expect(JSON.parse(saved.get(key)!).symbol).toBe('SOL');
  });

  it('merge what each reads once at start, this browser’s view included', () => {
    const stale = vi.fn();
    onStale(stale);
    saved.set(KEYS.chart, JSON.stringify({ layout: '1', sidebar: true }));
    const mine = read<{ layout: string; sidebar: boolean }>(KEYS.chart)!;
    saved.set(KEYS.chart, JSON.stringify({ layout: '2v', sidebar: true }));
    write(KEYS.chart, { ...mine, sidebar: false });
    expect(JSON.parse(saved.get(KEYS.chart)!)).toEqual({ layout: '2v', sidebar: false });
    expect(stale).toHaveBeenCalledWith(KEYS.chart);
  });

  it('let the last writer of a copy of the server’s own data win, without a word', () => {
    const stale = vi.fn();
    onStale(stale);
    saved.set(KEYS.alertLog, '[1]');
    read(KEYS.alertLog);
    saved.set(KEYS.alertLog, '[2]');
    write(KEYS.alertLog, [3]);
    expect(saved.get(KEYS.alertLog)).toBe('[3]');
    expect(stale).not.toHaveBeenCalled();
  });
});
