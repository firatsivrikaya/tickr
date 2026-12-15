// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFeed, MarketExtras, Ticker } from '../data/types';
import { Watchlist, type WatchlistOptions } from './watchlist';
import { addLists } from './watchlistTools';

let tick: (t: Ticker) => void = () => {};
const feed = {
  subscribeTickers: (_: string[], onTick: (t: Ticker) => void) => {
    tick = onTick;
    return () => {};
  },
  fetchFundamentalSummaries: async () => ({}),
} as unknown as DataFeed & MarketExtras;

const onChange = vi.fn();
const onColumns = vi.fn();

function build(opts: Partial<WatchlistOptions> = {}) {
  document.body.innerHTML =
    '<aside><button data-act="new-list"></button><button data-act="lists-menu"></button><div class="wl-cols"></div><div class="wl-sections"></div></aside>';
  const root = document.querySelector('aside')!;
  const list = new Watchlist(root, feed, {
    lists: [{ id: 'a', name: 'Stocks', symbols: ['NASDAQ:MSFT', 'NASDAQ:AAPL', 'NYSE:F'] }],
    activeId: 'a',
    columns: ['change', 'changePct'],
    onChange,
    onColumns,
    undo: () => {},
    ...opts,
  } as WatchlistOptions);
  return { root, list };
}
const order = () => [...document.querySelectorAll<HTMLElement>('li')].map((li) => li.dataset.symbol!.split(':')[1]);
const cells = (symbol: string) => [...document.querySelectorAll(`li[data-symbol="${symbol}"] .cell`)].map((c) => c.textContent);
const header = (key: string) => document.querySelector<HTMLElement>(`.wl-cols [data-sort=${key}]`)!;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => (f(), 0));
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.animate = (() => ({})) as never;
});
afterEach(() => vi.unstubAllGlobals());

describe('Watchlist', () => {
  it('sorts by a column, keeps it for the next visit, and gives back the hand-made order', () => {
    build();
    header('changePct').click();
    tick({ symbol: 'NYSE:F', price: 12, change: 1, changePct: 9 });
    tick({ symbol: 'NASDAQ:AAPL', price: 200, change: 2, changePct: 1 });
    expect(order()).toEqual(['F', 'AAPL', 'MSFT']);
    build();
    expect(header('changePct').dataset.dir).toBe('desc');
    header('changePct').click();
    expect(header('changePct').dataset.dir).toBe('asc');
    header('changePct').click();
    expect(order()).toEqual(['MSFT', 'AAPL', 'F']);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the columns chosen, and drops a sort whose column goes', () => {
    const { list } = build({ columns: ['volume', 'extended'] });
    tick({ symbol: 'NASDAQ:AAPL', price: 202, change: 4, changePct: 2, volume: 41_200_000, regularClose: 200, extended: 'post' });
    tick({ symbol: 'NASDAQ:MSFT', price: 400, change: 4, changePct: 1 });
    expect(cells('NASDAQ:AAPL')).toEqual(['41.2M', '+1.00%']);
    expect(cells('NASDAQ:MSFT')).toEqual(['—', '—']);
    header('volume').click();
    expect(order()[0]).toBe('AAPL');
    list.chooseColumns(['extended']);
    expect(onColumns).toHaveBeenCalledWith(['extended']);
    expect(list.sort).toBeNull();
    expect(order()).toEqual(['MSFT', 'AAPL', 'F']);
  });

  it('leaves the rows in place when a tick doesn’t change the order', () => {
    build();
    header('changePct').click();
    tick({ symbol: 'NYSE:F', price: 12, change: 1, changePct: 9 });
    const move = vi.spyOn(Element.prototype, 'insertBefore');
    tick({ symbol: 'NYSE:F', price: 13, change: 2, changePct: 10 });
    expect(move).not.toHaveBeenCalled();
  });

  it('adds imported lists beside the ones there', () => {
    const { list } = build();
    addLists(list, [{ name: 'Coins', symbols: ['BINANCE:BTCUSDT'] }]);
    const [lists, active] = onChange.mock.lastCall!;
    expect(lists.map((l: { name: string }) => l.name)).toEqual(['Stocks', 'Coins']);
    expect(active).toBe(lists[1].id);
  });
});
