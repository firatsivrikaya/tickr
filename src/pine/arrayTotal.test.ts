import { describe, expect, it } from 'vitest';
import { PineArray, type Runtime } from './runtime';

const plain = (items: unknown[]) => {
  const xs = items.filter((x): x is number => typeof x === 'number' && !Number.isNaN(x));
  return { sum: xs.reduce((s, x) => s + x, 0), count: xs.length };
};

describe('an array’s running total', () => {
  it('matches adding it all up, through any changes and undone previews', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rt = { commit: true, journal: new Map<unknown, () => void>() };
    const arr = new PineArray(rt as unknown as Runtime, []);
    for (let step = 0; step < 4000; step++) {
      if (random() < 0.2) {
        rt.journal.forEach((undo) => undo());
        rt.journal.clear();
        rt.commit = !rt.commit;
      }
      const kind = random();
      if (kind < 0.7) {
        arr.append(random() < 0.1 ? NaN : random() * 100);
      } else if (kind < 0.8) {
        arr.mutate().shift();
      } else if (kind < 0.9 && arr.items.length) {
        arr.mutate()[Math.floor(random() * arr.items.length)] = random();
      }
      if (random() < 0.6) {
        expect(arr.total()).toEqual(plain(arr.items));
      }
    }
    expect(arr.items.length).toBeGreaterThan(100);
  });
});
