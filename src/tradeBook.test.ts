import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTradeChange, parseTradeChange, TRADES_KEY, type Trade, type TradeCopy } from '../shared/trades';

let streamHandler: ((data: { version: number; store: string }) => void) | null = null;
let streamEvent = '';
vi.mock('./data/serverStream', () => ({
  serverStream: {
    wantTrades: () => {},
    on: (event: string, h: (data: { version: number; store: string }) => void) => {
      streamEvent = event;
      streamHandler = h;
    },
  },
}));

const { TradeBook } = await import('./tradeBook');

const trade = (id: string, qty = 1): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty, price: 100, time: 1000 });
const ids = (trades: Trade[]) => trades.map((t) => t.id).sort();

let server: TradeCopy;
let status: 'up' | 'down' | 'missing';
let browser: Map<string, string>;

beforeEach(() => {
  server = { store: 's', version: 0, trades: [] };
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
    server = { store: 's', version: 3, trades: [trade('a'), trade('b')] };
    const book = await open();
    await book.save(book.trades.filter((t) => t.id !== 'a'));
    expect(ids(server.trades)).toEqual(['b']);
  });

  it('takes another device’s change when the stream announces it', async () => {
    const book = await open();
    server = applyTradeChange(server, { set: [trade('elsewhere')], remove: [] });
    streamHandler!({ version: server.version, store: server.store });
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
    server = { store: 's', version: 2, trades: [trade('a'), trade('b')] };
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
    server = { store: 's', version: 5, trades: [trade('theirs')] };
    const book = await open();
    expect(ids(server.trades)).toEqual(['mine', 'theirs']);
    expect(ids(book.trades)).toEqual(['mine', 'theirs']);
  });

  it('refills a server that lost its trades', async () => {
    server = { store: 'old', version: 7, trades: [trade('a')] };
    await open();
    server = { store: 'new', version: 0, trades: [] };
    await open();
    expect(ids(server.trades)).toEqual(['a']);
  });

  it('doesn’t bring back a trade another device deleted', async () => {
    server = { store: 's', version: 1, trades: [trade('a')] };
    const book = await open();
    server = applyTradeChange(server, { set: [], remove: ['a'] });
    streamHandler!({ version: server.version, store: server.store });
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

  it('refills a server that lost its trades and has since passed this device’s version', async () => {
    server = { store: 'old', version: 2, trades: [trade('a'), trade('b')] };
    await open();
    server = { store: 'new', version: 2, trades: [trade('other')] };
    const book = await open();
    expect(ids(server.trades)).toEqual(['a', 'b', 'other']);
    expect(ids(book.trades)).toEqual(['a', 'b', 'other']);
  });

  it('sends a restored backup once the server is back, replacing what it held', async () => {
    server = { store: 's', version: 1, trades: [trade('old')] };
    await open();
    status = 'down';
    const book = new TradeBook(() => {});
    await book.start();
    await book.restore([trade('restored')]);
    status = 'up';
    await new TradeBook(() => {}).start();
    expect(ids(server.trades)).toEqual(['restored']);
  });

  it('keeps trying when the server is down at the start, and picks up what changed', async () => {
    vi.useFakeTimers();
    status = 'down';
    const book = new TradeBook(() => {});
    await book.start();
    status = 'up';
    server = { store: 's', version: 1, trades: [trade('elsewhere')] };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ids(book.trades)).toEqual(['elsewhere']);
  });

  it('carries on after a reply that wasn’t what it expected', async () => {
    const book = await open();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (init?.method === 'POST' ? new Response('<html>') : real(url, init)));
    await book.save([trade('a')]);
    vi.stubGlobal('fetch', real);
    await book.save([...book.trades, trade('b')]);
    expect(ids(server.trades)).toEqual(['a', 'b']);
  });

  it('lets holdings from before trades had dates seed only an empty store', async () => {
    browser.set(TRADES_KEY, JSON.stringify([{ ...trade('open-NASDAQ:AAPL') }]));
    server = { store: 's', version: 4, trades: [trade('real')] };
    const book = await open();
    expect(ids(server.trades)).toEqual(['real']);
    expect(ids(book.trades)).toEqual(['real']);
  });

  it('doesn’t bring back a trade removed elsewhere on a device from before stores had ids', async () => {
    browser.set('tickr-trades-version', '2');
    browser.set(TRADES_KEY, JSON.stringify([trade('kept'), trade('removed elsewhere')]));
    server = { store: 's', version: 3, trades: [trade('kept')] };
    await open();
    expect(ids(server.trades)).toEqual(['kept']);
  });

  it('keeps what two tabs changed while the server was away', async () => {
    status = 'down';
    const one = await open();
    const two = await open();
    await one.save([trade('a')]);
    await two.save([trade('b')]);
    status = 'up';
    await open();
    expect(ids(server.trades)).toEqual(['a', 'b']);
  });

  it('drops changes still waiting when a backup is restored', async () => {
    server = { store: 's', version: 1, trades: [trade('kept')] };
    const book = await open();
    status = 'down';
    await book.save([...book.trades, trade('oops')]);
    await book.restore([trade('kept')]);
    status = 'up';
    await open();
    expect(ids(server.trades)).toEqual(['kept']);
  });

  it('doesn\u2019t undo removals made elsewhere when the browser can\u2019t store anything', async () => {
    server = { store: 's', version: 1, trades: [trade('x'), trade('y')] };
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const book = await open();
    server = applyTradeChange(server, { set: [], remove: ['x'] });
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual(['y']);
  });

  it('keeps syncing after one reply that wasn\u2019t what it expected', async () => {
    const book = await open();
    vi.useFakeTimers();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async () => new Response('<html>'));
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    vi.stubGlobal('fetch', real);
    server = { store: 's', version: 2, trades: [trade('later')] };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ids(book.trades)).toEqual(['later']);
  });

  it('doesn\u2019t bring back a trade one device edited while another deleted it', async () => {
    server = { store: 's', version: 1, trades: [trade('a')] };
    const editing = await open();
    status = 'down';
    await editing.save([trade('a', 2)]);
    status = 'up';
    server = applyTradeChange(server, { set: [], remove: ['a'] });
    await (editing as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual([]);
    expect(ids(editing.trades)).toEqual([]);
  });

  it('brings a deleted trade back when a restored backup holds it', async () => {
    server = { store: 's', version: 2, trades: [], removed: ['a'] };
    const book = await open();
    await book.restore([trade('a')]);
    expect(ids(server.trades)).toEqual(['a']);
    expect(server.removed).toEqual([]);
  });

  it('restores in one step, whatever was in flight', async () => {
    server = { store: 's', version: 1, trades: [trade('old')] };
    const book = await open();
    const real = globalThis.fetch;
    let reached = false;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && !reached) {
        reached = true;
        void book.restore([trade('wanted')]);
      }
      return real(url, init);
    });
    await book.save([...book.trades, trade('wanted')]);
    await (book as unknown as { running: Promise<unknown> }).running;
    vi.stubGlobal('fetch', real);
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual(['wanted']);
    expect(ids(book.trades)).toEqual(['wanted']);
  });

  it('applies a restore once, when a lost reply makes it go again', async () => {
    server = { store: 's', version: 1, trades: [trade('old')] };
    const book = await open();
    const real = globalThis.fetch;
    let lose = true;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const res = await real(url, init);
      if (init?.method === 'POST' && lose) {
        lose = false;
        throw new TypeError('reply lost');
      }
      return res;
    });
    await book.restore([trade('kept')]);
    await book.save([...book.trades, trade('after')]);
    vi.stubGlobal('fetch', real);
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual(['after', 'kept']);
    expect(ids(book.trades)).toEqual(['after', 'kept']);
  });

  it('doesn\u2019t let a retry of a restore bring back what was deleted since', async () => {
    const first = applyTradeChange(server, { set: [trade('after')], remove: [], replace: { id: 'r', trades: [trade('kept')] } });
    const deleted = applyTradeChange(first, { set: [], remove: ['after'] });
    const retried = applyTradeChange(deleted, { set: [trade('after')], remove: [], replace: { id: 'r', trades: [trade('kept')] } });
    expect(ids(retried.trades)).toEqual(['kept']);
  });

  it('forgets an empty restore once it lands, so it can\u2019t delete what comes later', async () => {
    const book = await open();
    await book.restore([]);
    server = applyTradeChange(server, { set: [trade('later')], remove: [] });
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual(['later']);
    expect(ids(book.trades)).toEqual(['later']);
  });

  it('keeps syncing after a 404 from a server that has answered before', async () => {
    const book = await open();
    vi.useFakeTimers();
    status = 'missing';
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    status = 'up';
    server = { store: 's', version: 2, trades: [trade('later')] };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ids(book.trades)).toEqual(['later']);
  });

  it('keeps a change made after a restore that is still waiting', async () => {
    server = { store: 's', version: 1, trades: [trade('old')] };
    const book = await open();
    status = 'down';
    await book.restore([trade('kept')]);
    await book.save([...book.trades, trade('late')]);
    status = 'up';
    await open();
    expect(ids(server.trades)).toEqual(['kept', 'late']);
  });

  it('offers what only it holds when the store changes during a round', async () => {
    server = { store: 'old', version: 1, trades: [trade('held')] };
    const book = await open();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        server = { store: 'new', version: 0, trades: [] };
      }
      return real(url, init);
    });
    await book.save([...book.trades, trade('mine')]);
    vi.stubGlobal('fetch', real);
    await (book as unknown as { sync(): Promise<unknown> }).sync();
    expect(ids(server.trades)).toEqual(['held', 'mine']);
  });

  it('notices a new store with the same version from the stream', async () => {
    server = { store: 'old', version: 3, trades: [trade('held')] };
    const book = await open();
    server = { store: 'new', version: 3, trades: [] };
    streamHandler?.({ version: 3, store: 'new' });
    await vi.waitFor(() => expect(ids(server.trades)).toEqual(['held']));
    expect(ids(book.trades)).toEqual(['held']);
  });

  it('listens apart from the stock feed, whose live trades share the stream', async () => {
    await open();
    expect(streamEvent).not.toBe('trades');
    expect(streamEvent).toBe('ledger');
  });
});
