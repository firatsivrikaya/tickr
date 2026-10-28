import { describe, expect, it } from 'vitest';
import { Interest } from './interest.ts';

describe('Interest', () => {
  it('gives up once everyone waiting has given up', () => {
    const work = new Interest();
    const [a, b] = [new AbortController(), new AbortController()];
    work.join(a.signal);
    work.join(b.signal);
    a.abort();
    expect(work.signal.aborted).toBe(false);
    b.abort();
    expect(work.signal.aborted).toBe(true);
  });

  it('keeps going for a caller that never gives up', () => {
    const work = new Interest();
    const a = new AbortController();
    work.join(a.signal);
    work.join();
    a.abort();
    expect(work.signal.aborted).toBe(false);
  });
});
