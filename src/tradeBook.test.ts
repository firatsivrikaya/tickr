import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTradeChange, parseTradeChange, TRADES_KEY, type Trade, type TradeCopy } from '../shared/trades';

let streamHandler: ((data: { version: number }) => void) | null = null;
vi.mock('./data/serverStream', () => ({
  serverStream: { wantTrades: () => {}, on: (_: string, h: (data: { version: number }) => void) => (streamHandler = h) },
}));

const { TradeBook } = await import('./tradeBook');

const trade = (id: string, qty = 1): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty, price: 100, time: 1000 });
const ids = (trades: Trade[]) => trades.map((t) => t.id).sort();

let server: TradeCopy;
let status: 'up' | 'down' | 'missing';
let browser: Map<string, string>;

beforeEach(() => {
  server = { version: 0, trades: [] };
  status = 'up';
  browser = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => browser.get(k) ?? null,
    setItem: (k: string, v: string) => browser.set(k, v),
    removeItem: (k: string) => browser.delete(k),
  });
  vi.stubGlobal('document', { hidden: false, addEventListener: () => {} });
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (status === 'down') {
      throw new TypeError('offline');
    }
    if (status === 'missing') {
      return new Response('', { status: 404 });
    }
    if (init?.method === 'POST') {
      server = applyTradeChange(server, parseTradeChange(JSON.parse(String(init.body)))!);
    }
    return Response.json(server);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open() {
  const book = new TradeBook(() => {});
  await book.start();
  return book;
}

describe('trade book', () => {
  it('keeps a trade another window added when a window that hadn’t seen it saves', async () => {
    const stale = await open();
    const other = await open();
    await other.save([...other.trades, trade('a')]);
    await stale.save([...stale.trades, trade('z')]);
    expect(ids(server.trades)).toEqual(['a', 'z']);
    expect(ids(stale.trades)).toEqual(['a', 'z']);
  });

  it('removes only the trade that was removed', async () => {
    server = { version: 3, trades: [trade('a'), trade('b')] };
    const book = await open();
    await book.save(book.trades.filter((t) => t.id !== 'a'));
    expect(ids(server.trades)).toEqual(['b']);
  });

  it('takes another device’s change when the stream announces it', async () => {
    const book = await open();
    server = applyTradeChange(server, { set: [trade('elsewhere')], remove: [] });
    streamHandler!({ version: server.version });
    await vi.waitFor(() => expect(ids(book.trades)).toEqual(['elsewhere']));
  });

  it('holds a change made while the server is down and sends it once it is back', async () => {
    const book = await open();
    status = 'down';
    await book.save([trade('offline')]);
    expect(ids(book.trades)).toEqual(['offline']);
    expect(server.trades).toEqual([]);

    const reopened = new TradeBook(() => {});
    expect(ids(reopened.trades)).toEqual(['offline']);
    status = 'up';
    await reopened.start();
    expect(ids(server.trades)).toEqual(['offline']);
  });

  it('sends a removal made offline without bringing the trade back', async () => {
    server = { version: 2, trades: [trade('a'), trade('b')] };
    const book = await open();
    status = 'down';
    await book.save(book.trades.filter((t) => t.id !== 'a'));
    status = 'up';
    await book.save(book.trades);
    expect(ids(server.trades)).toEqual(['b']);
    expect(ids(book.trades)).toEqual(['b']);
  });

  it('adds what only this device holds on its first sync, without dropping the server’s', async () => {
    browser.set(TRADES_KEY, JSON.stringify([trade('mine')]));
    server = { version: 5, trades: [trade('theirs')] };
    const book = await open();
    expect(ids(server.trades)).toEqual(['mine', 'theirs']);
    expect(ids(book.trades)).toEqual(['mine', 'theirs']);
  });

  it('refills a server that lost its trades', async () => {
    server = { version: 7, trades: [trade('a')] };
    await open();
    server = { version: 0, trades: [] };
    await open();
    expect(ids(server.trades)).toEqual(['a']);
  });

  it('doesn’t bring back a trade another device deleted', async () => {
    server = { version: 1, trades: [trade('a')] };
    const book = await open();
    server = applyTradeChange(server, { set: [], remove: ['a'] });
    streamHandler!({ version: server.version });
    await vi.waitFor(() => expect(book.trades).toEqual([]));
    expect(server.trades).toEqual([]);
  });

  it('works from the browser alone without a server, and stops asking', async () => {
    status = 'missing';
    const calls = vi.spyOn(globalThis, 'fetch');
    const book = await open();
    await book.save([trade('local')]);
    expect(ids(book.trades)).toEqual(['local']);
    expect(calls).toHaveBeenCalledTimes(1);
  });
});
