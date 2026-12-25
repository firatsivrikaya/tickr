// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { SearchOutcome } from '../data/composite';
import type { SymbolInfo } from '../data/symbols';
import { searchView, SymbolSearch } from './symbolSearch';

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

describe('Enter in the symbol search', () => {
  function opened() {
    document.body.innerHTML =
      '<dialog><input /><div class="search-tabs"></div><p class="search-status"></p><ul></ul><p class="search-note"></p></dialog>';
    const dialog = document.querySelector('dialog')!;
    dialog.showModal = () => dialog.setAttribute('open', '');
    dialog.close = () => dialog.removeAttribute('open');
    Element.prototype.scrollIntoView = () => {};
    const answers = new Map<string, (o: SearchOutcome) => void>();
    const search = (q: string) => new Promise<SearchOutcome>((resolve) => answers.set(q, resolve));
    const picked = vi.fn();
    const ui = new SymbolSearch(dialog, { search, suggestions: () => [btc], stocksProblem: async () => null, onConnect() {}, prefetch() {} });
    ui.open(picked);
    const input = dialog.querySelector('input')!;
    const type = (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input'));
    };
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const answer = async (q: string, results: SymbolInfo[]) => {
      answers.get(q)!({ results, markets: [...both], failed: [] });
      await Promise.resolve();
    };
    return { dialog, picked, type, enter, answer };
  }

  it('waits for what was typed instead of opening an earlier result', async () => {
    const s = opened();
    s.type('aapl');
    s.enter();
    expect(s.picked).not.toHaveBeenCalled();
    await s.answer('aapl', [aapl]);
    expect(s.picked).toHaveBeenCalledExactlyOnceWith(aapl.id);
  });

  it('opens nothing once more is typed or the search is closed', async () => {
    const s = opened();
    s.type('aapl');
    s.enter();
    s.type('aaplx');
    await s.answer('aapl', [aapl]);
    s.enter();
    s.dialog.close();
    await s.answer('aaplx', [aapl]);
    expect(s.picked).not.toHaveBeenCalled();
  });
});
