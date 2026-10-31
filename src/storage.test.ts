import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onWriteFailed, read, write } from './storage';

let full = false;
const saved = new Map<string, string>();

beforeEach(() => {
  full = false;
  saved.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      saved.set(k, v);
    },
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
