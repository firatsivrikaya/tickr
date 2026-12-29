import { expect, it } from 'vitest';
import type { WireNews } from '../shared/stocks.ts';
import { newestOf } from './alpaca.ts';

const page = (times: number[], next: string | null) => ({
  stories: times.map((t): WireNews => ({ id: t, t, headline: 'x', summary: '', source: '', url: 'https://x', symbols: [] })),
  next,
});

it('stops where the shortest of the pages ends, as there may be more of its symbols before that', () => {
  const { stories, more } = newestOf([page([90, 70, 50], 'more'), page([95, 70, 40, 10], null)]);
  expect(stories.map((s) => s.t)).toEqual([95, 90, 70, 50]);
  expect(more).toBe(true);
  expect(newestOf([page([5], null)])).toMatchObject({ stories: [{ t: 5 }], more: false });
});
