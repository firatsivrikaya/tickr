import { expect, it } from 'vitest';
import type { NewsStory } from '../data/types';
import { namesOf, shownStories } from './listNews';

const story = (id: number, t: number, headline: string, companies = 1): NewsStory => ({
  id,
  t,
  headline,
  summary: '',
  source: '',
  url: 'https://x',
  symbols: Array.from({ length: companies }, (_, i) => `S${i}`),
});

it('asks for each symbol by the name the news has for it', () => {
  const names = namesOf(['NASDAQ:AAPL', 'BINANCE:BTCUSDT', 'BINANCE:BTCUSDT.P', 'INDEX:VIX']);
  expect([...names]).toEqual([
    ['AAPL', 'NASDAQ:AAPL'],
    ['BTCUSD', 'BINANCE:BTCUSDT'],
  ]);
});

it('shows the newest first, without roundups unless wanted, and only what has a word', () => {
  const all = [story(1, 10, 'Apple plans a buyback'), story(2, 30, 'Movers of the day', 9), story(3, 20, 'Guidance raised')];
  const ids = (words: string, roundups: boolean) => shownStories(all, words, roundups).map((s) => s.id);
  expect(ids('', false)).toEqual([3, 1]);
  expect(ids('', true)).toEqual([2, 3, 1]);
  expect(ids('Buyback, dividend', true)).toEqual([1]);
});
