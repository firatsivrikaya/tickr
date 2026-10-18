import { describe, expect, it } from 'vitest';
import type { SymbolInfo } from '../data/symbols';
import { searchView } from './symbolSearch';

const btc: SymbolInfo = { id: 'BINANCE:BTCUSDT', ticker: 'BTCUSDT', exchange: 'BINANCE', market: 'crypto' };
const aapl: SymbolInfo = { id: 'NASDAQ:AAPL', ticker: 'AAPL', exchange: 'NASDAQ', market: 'us' };
const both = ['crypto', 'us'] as const;

describe('searchView', () => {
  it('shows matches from every market that answered', () => {
    expect(searchView({ results: [btc, aapl], markets: [...both], failed: [] }, '')).toEqual({
      kind: 'results',
      results: [btc, aapl],
      note: null,
    });
  });

  it('keeps a real empty result as no matches', () => {
    expect(searchView({ results: [], markets: [...both], failed: [] }, '')).toEqual({ kind: 'empty', note: null });
  });

  it('reports an outage when every searched market failed', () => {
    expect(searchView({ results: [], markets: [...both], failed: [...both] }, '')).toEqual({ kind: 'offline' });
  });

  it('shows what one market found and names the one that failed', () => {
    expect(searchView({ results: [btc], markets: [...both], failed: ['us'] }, '')).toEqual({
      kind: 'results',
      results: [btc],
      note: 'US stocks search unavailable',
    });
    expect(searchView({ results: [], markets: [...both], failed: ['us'] }, '')).toEqual({
      kind: 'empty',
      note: 'US stocks search unavailable',
    });
  });

  it('judges a market tab on that market alone', () => {
    const outcome = { results: [btc], markets: [...both], failed: ['us' as const] };
    expect(searchView(outcome, 'us')).toEqual({ kind: 'offline' });
    expect(searchView(outcome, 'crypto')).toEqual({ kind: 'results', results: [btc], note: null });
  });

  it('treats suggestions, which search no market, as plain results', () => {
    expect(searchView({ results: [btc], markets: [], failed: [] }, '')).toEqual({ kind: 'results', results: [btc], note: null });
  });
});
