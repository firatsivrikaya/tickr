import { describe, expect, it, vi } from 'vitest';
import { AlpacaClient, inSession, marketTrade, mergeDelayed, newYorkYears, overnightOpen, quotePart, sessionBars, mergeRecent, officialPreviousClose, plainText, previousClose, sessionPart, withOvernight } from './alpaca.ts';
import { allocate, pollInterval, type Listener } from './hub.ts';

const alpaca = () =>
  new AlpacaClient({ keyId: 'k', secret: 's', feed: 'iex', dataUrl: 'https://d.test', tradingUrl: 'https://t.test', streamUrl: '', streamLimit: 30 });
const listener = (chart: string[], watch: string[]): Listener => ({ chart: new Set(chart), watch: new Set(watch), send: () => {} });

describe('overnightOpen', () => {
  const day = (d: string) => ({ d, pre: '04:00', o: '09:30', c: '16:00', post: '20:00' });
  const days = [day('2026-10-29'), day('2026-10-30'), day('2026-11-02')] as never;

  it('runs from the evening before a trading day to its morning', () => {
    expect(overnightOpen(days, Date.parse('2026-10-30T02:00:00Z'))).toBe(true);
    expect(overnightOpen(days, Date.parse('2026-11-02T02:00:00Z'))).toBe(true);
    expect(overnightOpen(days, Date.parse('2026-11-02T06:00:00Z'))).toBe(true);
  });

  it('doesn\u2019t run on Friday night or Saturday', () => {
    expect(overnightOpen(days, Date.parse('2026-10-31T01:00:00Z'))).toBe(false);
    expect(overnightOpen(days, Date.parse('2026-10-31T04:13:00Z'))).toBe(false);
    expect(overnightOpen(days, Date.parse('2026-10-31T20:00:00Z'))).toBe(false);
  });

  it('keeps to 8 pm to 4 am without a calendar', () => {
    expect(overnightOpen([], Date.parse('2026-10-30T02:00:00Z'))).toBe(true);
    expect(overnightOpen([], Date.parse('2026-10-30T15:00:00Z'))).toBe(false);
  });
});

describe('quotePart', () => {
  const days = [{ d: '2026-10-30', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }] as never;
  const lastMinute = Date.parse('2026-10-30T23:59:00Z');

  it('labels an after-hours trade while after-hours is on', () => {
    expect(quotePart(days, lastMinute, Date.parse('2026-10-30T23:59:30Z'))).toBe('post');
  });

  it('labels nothing once that session is over, however late its last trade was', () => {
    expect(quotePart(days, lastMinute, Date.parse('2026-10-31T14:00:00Z'))).toBeUndefined();
  });

  it('labels nothing for a regular trade', () => {
    expect(quotePart(days, Date.parse('2026-10-30T15:00:00Z'), Date.parse('2026-10-30T15:00:01Z'))).toBeUndefined();
  });
});

describe('quotePart at the start of a session', () => {
  const days = [{ d: '2026-10-30', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }];

  it('names a live trade in the first minutes after the close', () => {
    expect(quotePart(days, Date.parse('2026-10-30T20:03:00Z'), Date.parse('2026-10-30T20:04:00Z'))).toBe('post');
  });

  it('names a live trade in the first minutes before the open', () => {
    expect(quotePart(days, Date.parse('2026-10-30T08:03:00Z'), Date.parse('2026-10-30T08:04:00Z'))).toBe('pre');
  });
});

describe('newYorkYears', () => {
  it('counts the evening of New Year’s Eve in the year it is in New York', () => {
    expect(newYorkYears([{ t: Date.parse('2027-01-01T00:30:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 }])).toEqual([2026]);
  });
});

describe('sessionBars', () => {
  const days = [{ d: '2026-10-30', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }] as never;
  const bar = (t: string, c: number) => ({ t: Date.parse(t), o: c, h: c, l: c, c, v: 1 });

  it('keeps pre-market, regular and after-hours bars, and drops what\u2019s stamped outside them', () => {
    const bars = [
      bar('2026-10-30T08:00:00Z', 215),
      bar('2026-10-30T15:00:00Z', 200),
      bar('2026-10-30T23:59:00Z', 197.9),
      bar('2026-10-31T00:30:00Z', 208),
      bar('2026-10-31T04:59:00Z', 209.7),
    ];
    expect(sessionBars(bars, days).map((b) => b.c)).toEqual([215, 200, 197.9]);
  });

  it('leaves bars alone without a calendar', () => {
    expect(sessionBars([bar('2026-10-31T04:59:00Z', 209.7)], [])).toHaveLength(1);
  });

  it('keeps the overnight feed\u2019s bars only on nights that lead into a trading day', () => {
    const week = [{ d: '2026-10-29', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }, ...days] as never;
    const night = [bar('2026-10-30T02:00:00Z', 210), bar('2026-10-30T15:00:00Z', 200), bar('2026-10-31T02:00:00Z', 211)];
    expect(sessionBars(night, week, true).map((b) => b.c)).toEqual([210]);
  });
});

describe('withOvernight', () => {
  const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });

  it('slots overnight bars between the day\u2019s, from the first day bar on', () => {
    expect(withOvernight([bar(10), bar(20)], [bar(5), bar(15), bar(25)]).map((b) => b.t)).toEqual([10, 15, 20, 25]);
  });
});

describe('marketTrade', () => {
  const days = [{ d: '2026-10-30', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }] as never;
  const snapshot = {
    latestTrade: { p: 209.7, t: '2026-10-31T04:59:00Z' },
    dailyBar: { c: 196.4, t: '2026-10-30T04:00:00Z' } as never,
    prevDailyBar: { c: 218.34 } as never,
  };
  const lastBar = { c: 197.91, t: '2026-10-30T23:59:00Z' } as never;

  it('takes the session\u2019s last minute over a trade reported after it ended', () => {
    expect(marketTrade(snapshot, days, lastBar).latestTrade).toEqual({ p: 197.91, t: '2026-10-30T23:59:00Z' });
  });

  it('keeps a trade made during a session, after-hours included', () => {
    const during = { ...snapshot, latestTrade: { p: 197.91, t: '2026-10-30T23:50:00Z' } };
    expect(marketTrade(during, days, lastBar).latestTrade?.p).toBe(197.91);
  });

  it('falls back to the close, dated at the close, so an older overnight trade can\u2019t pass for newer', () => {
    const early = { latestTrade: { p: 209.7, t: '2026-10-30T07:30:00Z' }, dailyBar: { t: '2026-10-30T04:00:00Z', o: 205, h: 205, l: 205, c: 205, v: 1 } };
    expect(Date.parse(marketTrade(early, days).latestTrade!.t)).toBeLessThanOrEqual(Date.parse(early.latestTrade.t));
    const { latestTrade } = marketTrade(snapshot, days);
    expect(latestTrade?.p).toBe(196.4);
    expect(mergeDelayed({ latestTrade }, { latestTrade: { p: 207.3, t: '2026-10-30T07:53:00Z' } })).toBeNull();
  });

  it('leaves a snapshot alone until the calendar is known', () => {
    expect(marketTrade(snapshot, []).latestTrade?.p).toBe(209.7);
  });

  it('measures Friday from Thursday\u2019s close once the stray trade is gone', () => {
    const shown = marketTrade(snapshot, days, lastBar);
    expect(previousClose(shown, Date.parse(shown.latestTrade!.t))).toBe(218.34);
  });
});

describe('stream allocation', () => {
  it('streams chart symbols first, then watchlists in order, up to the limit', () => {
    const { wanted, streamed } = allocate([listener([], ['A', 'B', 'C']), listener(['Z'], ['B', 'D'])], 3);
    expect(wanted).toEqual(['Z', 'A', 'B', 'C', 'D']);
    expect([...streamed]).toEqual(['Z', 'A', 'B']);
  });

  it('paces snapshot polling by the calls each poll made', () => {
    expect(pollInterval(1)).toBe(1_000);
    expect(pollInterval(2)).toBe(1_500);
    expect(pollInterval(5)).toBe(3_750);
  });
});

describe('free-plan history stitching', () => {
  const bar = (t: number, c: number) => ({ t, o: c, h: c, l: c, c, v: 100 });

  it('updates the overlapping bar and appends newer ones', () => {
    const history = [bar(1, 10), bar(2, 11)];
    const recent = [{ ...bar(2, 13), h: 14, l: 9, v: 5 }, bar(3, 12)];
    expect(mergeRecent(history, recent)).toEqual([bar(1, 10), { ...bar(2, 13), o: 11, h: 14, l: 9, v: 100 }, bar(3, 12)]);
  });
});

describe('settled bars', () => {
  it('keeps the official close on the same bar once history is past the session', () => {
    const bar = (t: number, c: number) => ({ t, o: c, h: c, l: c, c, v: 100 });
    expect(mergeRecent([bar(1, 100.5)], [bar(1, 100.4)], true)).toEqual([bar(1, 100.5)]);
    expect(mergeRecent([bar(1, 100.5)], [bar(1, 100.4), bar(2, 99)], true)).toEqual([bar(1, 100.5), bar(2, 99)]);
  });
});

describe('a failed look-up of when a ticker listed', () => {
  it('still answers with its corporate actions, and leaves nothing unhandled', async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', note);
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      new URL(url).pathname === '/v2/stocks/bars'
        ? new Response('down', { status: 500 })
        : new Response(JSON.stringify({ corporate_actions: { forward_splits: [{ symbol: 'AAPL', ex_date: '2020-08-31', old_rate: 1, new_rate: 4 }] } })),
    ));
    try {
      expect((await alpaca().actions('AAPL')).splits).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
      vi.unstubAllGlobals();
    }
  });
});

describe('previous close', () => {
  const now = Date.parse('2026-10-16T15:00:00Z');
  const daily = (iso: string, c: number) => ({ t: iso, o: c, h: c, l: c, c, v: 1 });

  it('uses the prior day when today has traded', () => {
    expect(previousClose({ dailyBar: daily('2026-10-16T04:00:00Z', 101), prevDailyBar: daily('2026-10-15T04:00:00Z', 100) }, now)).toBe(100);
  });

  it("takes the full market's close over IEX's, whether its 15-minute-late day is yesterday's or today's", () => {
    const live = { dailyBar: daily('2026-10-16T04:00:00Z', 101), prevDailyBar: daily('2026-10-15T04:00:00Z', 99.9) };
    const stillYesterday = { dailyBar: daily('2026-10-15T04:00:00Z', 100), prevDailyBar: daily('2026-10-14T04:00:00Z', 95) };
    const today = { dailyBar: daily('2026-10-16T04:00:00Z', 101), prevDailyBar: daily('2026-10-15T04:00:00Z', 100) };
    expect(officialPreviousClose(live, stillYesterday, now)).toBe(100);
    expect(officialPreviousClose(live, today, now)).toBe(100);
    expect(officialPreviousClose(live, undefined, now)).toBe(99.9);
  });

  it("never measures a stock IEX hasn't traded today against today's price", () => {
    const live = { dailyBar: daily('2026-10-15T04:00:00Z', 99.9), prevDailyBar: daily('2026-10-14T04:00:00Z', 95) };
    const whole = { dailyBar: daily('2026-10-16T04:00:00Z', 120), prevDailyBar: daily('2026-10-15T04:00:00Z', 100) };
    expect(officialPreviousClose(live, whole, Date.parse('2026-10-15T19:00:00Z'))).toBe(95);
  });

  it("keeps the last session's change over a weekend, until a new session trades", () => {
    const friday = { dailyBar: daily('2026-10-16T04:00:00Z', 101), prevDailyBar: daily('2026-10-15T04:00:00Z', 100) };
    const lastTrade = { p: 101, t: '2026-10-16T23:59:00Z' };
    expect(previousClose(friday, Date.parse(lastTrade.t))).toBe(100);
  });

  it('falls back to the clock when there is no trade to go by', () => {
    expect(previousClose({ dailyBar: daily('2026-10-15T04:00:00Z', 99), prevDailyBar: daily('2026-10-14T04:00:00Z', 98) }, now)).toBe(99);
  });

  it('measures pre-market trades on a new day from the last close', () => {
    const premarket = { p: 102, t: '2026-10-16T10:00:00Z' };
    const snapshot = { dailyBar: daily('2026-10-15T04:00:00Z', 99), prevDailyBar: daily('2026-10-14T04:00:00Z', 98), latestTrade: premarket };
    expect(previousClose(snapshot, Date.parse(premarket.t))).toBe(99);
  });

  it('measures a delayed pre-market trade from the last close, though the snapshot last traded yesterday', () => {
    const yesterday = { p: 206.69, t: '2026-11-03T20:59:59Z' };
    const snapshot = { dailyBar: daily('2026-11-03T05:00:00Z', 206.69), prevDailyBar: daily('2026-11-02T05:00:00Z', 202.06), latestTrade: yesterday };
    expect(previousClose(snapshot, Date.parse('2026-11-04T11:20:00Z'))).toBe(206.69);
  });
});

describe('trading calendar', () => {
  it('serves Alpaca calendar days, including early closes', async () => {
    const day = { date: '2026-11-27', open: '09:30', close: '13:00', session_open: '0400', session_close: '1700' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([day]))));
    try {
      const client = alpaca();
      expect(await client.calendar(2026)).toEqual([{ d: '2026-11-27', pre: '04:00', o: '09:30', c: '13:00', post: '17:00' }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('batched recent intraday bars', () => {
  it('loads a week of hourly bars for many stocks in three calls, not a few per stock: the day, the night and the live tail', async () => {
    const urls: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(new URL(url));
      const bars = (c: number) => [{ t: new Date(Date.now() - 3_600_000).toISOString(), o: c, h: c, l: c, c, v: 1 }];
      return new Response(JSON.stringify({ bars: { AAPL: bars(1), MSFT: bars(2), NVDA: bars(3) } }));
    }));
    try {
      const out = await alpaca().barsMany(['AAPL', 'MSFT', 'NVDA'], '1h', 200);
      const bars = urls.filter((u) => u.pathname.endsWith('/bars'));
      expect(bars.map((u) => u.searchParams.get('feed')).sort()).toEqual(['boats', 'iex', 'sip']);
      expect(bars.every((u) => u.searchParams.get('adjustment') === 'split')).toBe(true);
      expect(bars.every((u) => u.searchParams.get('symbols') === 'AAPL,MSFT,NVDA' && u.searchParams.get('timeframe') === '1Hour')).toBe(true);
      const span = Date.now() - Date.parse(urls.find((u) => u.searchParams.get('feed') === 'sip')!.searchParams.get('start')!);
      expect(span / 86_400_000).toBeGreaterThan(17);
      expect(span / 86_400_000).toBeLessThan(25);
      expect(Object.keys(out)).toEqual(['AAPL', 'MSFT', 'NVDA']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a chart\u2019s bars', () => {
  it('asks for split-adjusted prices', async () => {
    const urls: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(new URL(url));
      return new Response(JSON.stringify({ bars: { AAPL: [{ t: new Date().toISOString(), o: 1, h: 1, l: 1, c: 1, v: 1 }] } }));
    }));
    try {
      await alpaca().bars('AAPL', '1d', undefined, 5);
      const bars = urls.filter((u) => u.pathname.endsWith('/bars'));
      expect(bars.length).toBeGreaterThan(0);
      expect(bars.every((u) => u.searchParams.get('adjustment') === 'split')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('dividend-adjusted bars', () => {
  it('are asked for and cached apart from the unadjusted ones alerts read', async () => {
    const asked: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      const adjustment = searchParams.get('adjustment');
      if (pathname.endsWith('/bars') && searchParams.get('limit') !== '1') {
        asked.push(adjustment);
      }
      const c = adjustment === 'all' ? 97 : 100;
      return new Response(JSON.stringify({ bars: { AAPL: [{ t: '2026-11-02T05:00:00Z', o: c, h: c, l: c, c, v: 1 }] } }));
    }));
    try {
      const client = alpaca();
      const close = async (adjustment?: 'all') => (await client.bars('AAPL', '1d', undefined, 5, false, undefined, true, adjustment))[0].c;
      expect(await close('all')).toBe(97);
      expect(await close()).toBe(100);
      expect(await close('all')).toBe(97);
      expect((await client.backgroundBars('AAPL', '1d', undefined, 5, undefined, true, 'all'))?.[0].c).toBe(97);
      expect(asked.filter((a) => a === 'all')).toHaveLength(asked.length / 2);
      expect((await client.barsMany(['AAPL'], '1d', 5, 'all')).AAPL[0].c).toBe(97);
      expect((await client.barsMany(['AAPL'], '1d', 5)).AAPL[0].c).toBe(100);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('batched bars across many pages', () => {
  const pagedByStock = (inFlight = { now: 0, most: 0 }) =>
    vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.get('feed') === 'iex') {
        return new Response(JSON.stringify({ bars: {} }));
      }
      inFlight.most = Math.max(inFlight.most, ++inFlight.now);
      await new Promise((r) => setTimeout(r, 5));
      inFlight.now--;
      const symbols = u.searchParams.get('symbols')!.split(',');
      const i = Number(u.searchParams.get('page_token') ?? 0);
      const bar = { t: new Date(Date.now() - 86_400_000).toISOString(), o: 1, h: 1, l: 1, c: 1, v: 1 };
      return new Response(JSON.stringify({ bars: { [symbols[i]]: [bar] }, next_page_token: i + 1 < symbols.length ? String(i + 1) : null }));
    });
  const tickers = Array.from({ length: 14 }, (_, i) => `S${String.fromCharCode(65 + i)}`);

  it('follows the pages until every stock is in, however many that takes', async () => {
    vi.stubGlobal('fetch', pagedByStock());
    try {
      const out = await alpaca().barsMany(tickers, '1h', 100);
      expect(tickers.filter((t) => !out[t]?.length)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fetches many stocks’ intraday pages side by side, not one after another', async () => {
    const inFlight = { now: 0, most: 0 };
    vi.stubGlobal('fetch', pagedByStock(inFlight));
    try {
      await alpaca().barsMany(tickers, '1h', 100);
      expect(inFlight.most).toBeGreaterThanOrEqual(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('answers the same batch asked again from every tab with one fetch', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ bars: {} })));
    vi.stubGlobal('fetch', fetch);
    try {
      const client = alpaca();
      await client.barsMany(['AAPL', 'MSFT'], '5m', 300);
      const once = fetch.mock.calls.length;
      await Promise.all([client.barsMany(['AAPL', 'MSFT'], '5m', 300), client.barsMany(['AAPL', 'MSFT'], '5m', 300)]);
      expect(fetch.mock.calls.length).toBe(once);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('abandoned loads', () => {
  function slowAlpaca() {
    const held: (() => void)[] = [];
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      calls += new URL(url).searchParams.get('timeframe') === '30Min' ? 1 : 0;
      return new Promise<Response>((r) => held.push(() => r(new Response(JSON.stringify({ bars: {} })))));
    }));
    const release = async () => {
      for (let i = 0; i < 50; i++) {
        held.splice(0).forEach((go) => go());
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    return { client: alpaca(), calls: () => calls, release };
  }

  it('never makes the calls still queued for a chart nobody waits for any more', async () => {
    const { client, calls, release } = slowAlpaca();
    try {
      const gone = new AbortController();
      const load = client.bars('AAPL', '30m', undefined, 5000, false, gone.signal).catch((e: Error) => e);
      await new Promise((r) => setTimeout(r, 0));
      const started = calls();
      gone.abort();
      await release();
      expect(await load).toBeInstanceOf(Error);
      expect(calls()).toBe(started);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts again for a request that comes just after a load was given up', async () => {
    const { client, release } = slowAlpaca();
    try {
      const gone = new AbortController();
      const first = client.bars('AAPL', '30m', undefined, 5000, false, gone.signal).catch(() => null);
      gone.abort();
      const again = client.bars('AAPL', '30m', undefined, 5000);
      await release();
      await first;
      expect(await again).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps loading while another request still waits for the same bars', async () => {
    const { client, calls, release } = slowAlpaca();
    try {
      const gone = new AbortController();
      const first = client.bars('AAPL', '30m', undefined, 5000, false, gone.signal).catch(() => null);
      const second = client.bars('AAPL', '30m', undefined, 5000);
      await new Promise((r) => setTimeout(r, 0));
      const started = calls();
      gone.abort();
      await release();
      await first;
      expect(await second).toEqual([]);
      expect(calls()).toBeGreaterThan(started);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Alpaca usage', () => {
  it('counts calls by endpoint over the last minute and ten, retries and refusals included', async () => {
    let refuse = 1;
    vi.stubGlobal('fetch', vi.fn(async () => (refuse-- > 0 ? new Response('', { status: 429 }) : new Response('[]'))));
    try {
      const client = new AlpacaClient(
        { keyId: 'k', secret: 's', feed: 'iex', dataUrl: 'https://d.test', tradingUrl: 'https://t.test', streamUrl: '', streamLimit: 30 },
        async () => {},
      );
      await client.calendar(2026);
      await client.calendar(2027);
      const usage = client.usage();
      expect(usage.lastMinute).toBe(3);
      expect(usage.byEndpoint).toEqual([{ what: '/v2/calendar', lastMinute: 3, last10Minutes: 3, refused: 1 }]);
      expect(client.usage(Date.now() + 2 * 60_000).byEndpoint[0]).toMatchObject({ lastMinute: 0, last10Minutes: 3 });
      expect(client.usage(Date.now() + 11 * 60_000).byEndpoint).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('trading session check', () => {
  const days = [
    { d: '2026-10-16', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' },
    { d: '2026-11-27', pre: '04:00', o: '09:30', c: '13:00', post: '17:00' },
  ];

  it('covers pre-market through after-hours plus the delayed feed lag, in New York time', () => {
    expect(inSession(days, Date.parse('2026-10-16T07:59:00Z'))).toBe(false);
    expect(inSession(days, Date.parse('2026-10-16T08:00:00Z'))).toBe(true);
    expect(inSession(days, Date.parse('2026-10-17T00:14:00Z'))).toBe(true);
    expect(inSession(days, Date.parse('2026-10-17T00:15:00Z'))).toBe(false);
  });

  it('follows early closes and skips days without a session', () => {
    expect(inSession(days, Date.parse('2026-11-27T22:14:00Z'))).toBe(true);
    expect(inSession(days, Date.parse('2026-11-27T22:15:00Z'))).toBe(false);
    expect(inSession(days, Date.parse('2026-11-26T15:00:00Z'))).toBe(false);
  });
});

describe('session part of a trade', () => {
  const days = [{ d: '2026-10-16', pre: '04:00', o: '09:30', c: '16:00', post: '20:00' }];

  it('labels pre-market, regular and after-hours trades in New York time', () => {
    expect(sessionPart(days, Date.parse('2026-10-16T12:00:00Z'))).toBe('pre');
    expect(sessionPart(days, Date.parse('2026-10-16T13:30:00Z'))).toBe('regular');
    expect(sessionPart(days, Date.parse('2026-10-16T20:00:00Z'))).toBe('post');
    expect(sessionPart(days, Date.parse('2026-10-17T00:00:00Z'))).toBeNull();
  });
});

describe('after-hours prices from the delayed full market', () => {
  const live = { latestTrade: { p: 262.5, t: '2026-10-19T19:59:59Z' } };
  it('takes the delayed trade when it is newer than the last IEX trade', () => {
    expect(mergeDelayed(live, { latestTrade: { p: 262.53, t: '2026-10-19T20:15:57Z' } })).toEqual({ p: 262.53, t: Date.parse('2026-10-19T20:15:57Z') });
  });
  it('keeps the IEX trade when it is the newer one, or nothing came back', () => {
    expect(mergeDelayed(live, { latestTrade: { p: 262.4, t: '2026-10-19T19:50:00Z' } })).toBeNull();
    expect(mergeDelayed(live, undefined)).toBeNull();
  });
});

describe('overnight prices from Blue Ocean', () => {
  it('labels a newer overnight trade, 15 minutes late, outside every session', async () => {
    const now = Date.parse('2026-10-20T06:00:00Z');
    const calendar = ['2026-10-19', '2026-10-20'].map((date) => ({ date, open: '09:30', close: '16:00', session_open: '0400', session_close: '2000' }));
    const snaps: Record<string, unknown> = {
      delayed_sip: { AAPL: { latestTrade: { p: 250, t: '2026-10-19T23:59:00Z' }, dailyBar: { c: 249, t: '2026-10-19T04:00:00Z' } } },
      overnight: { AAPL: { latestTrade: { p: 251, t: '2026-10-20T05:40:00Z' } } },
    };
    vi.useFakeTimers({ now, toFake: ['Date'] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      return new Response(JSON.stringify(u.pathname === '/v2/calendar' ? calendar : snaps[u.searchParams.get('feed')!]));
    }));
    try {
      const client = alpaca();
      await client.calendar(2026);
      const spent = { calls: 0 };
      const [q] = await client.quotes(['AAPL'], spent);
      expect(q).toMatchObject({ p: 251, rc: 249, x: 'overnight', dl: 1 });
      expect(spent.calls).toBe(2);
      const again = { calls: 0 };
      await client.quotes(['AAPL'], again);
      expect(again.calls).toBe(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('reads declared dividends too, a hundred stocks a call however many are asked for', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-15T15:00:00Z'), toFake: ['Date'] });
    const asked: URLSearchParams[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(new URL(url).searchParams);
      return new Response(JSON.stringify({ corporate_actions: { cash_dividends: [{ symbol: 'T7', ex_date: '2026-12-31', rate: 0.27, payable_date: '2027-01-15' }] } }));
    }));
    try {
      const client = alpaca();
      const tickers = Array.from({ length: 450 }, (_, i) => `T${i}`);
      const found = await client.dividends(tickers);
      expect(asked).toHaveLength(5);
      expect(asked[0].get('end')! > '2027-06-01').toBe(true);
      expect(Object.keys(found)).toHaveLength(450);
      expect(found.T7).toEqual([{ d: '2026-12-31', a: 0.27, pay: '2027-01-15' }]);
      expect(found.T8).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('carries the whole market’s volume, read once a minute, without waiting for it', async () => {
    const now = Date.parse('2026-10-19T18:00:00Z');
    const snap = (v: number) => ({ AAPL: { latestTrade: { p: 250, t: '2026-10-19T17:59:59Z' }, dailyBar: { c: 250, o: 248, v, t: '2026-10-19T04:00:00Z' } } });
    const asked: string[] = [];
    vi.useFakeTimers({ now, toFake: ['Date'] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/v2/calendar') {
        return new Response(JSON.stringify([{ date: '2026-10-19', open: '09:30', close: '16:00', session_open: '0400', session_close: '2000' }]));
      }
      const feed = u.searchParams.get('feed')!;
      asked.push(feed);
      return new Response(JSON.stringify(snap(feed === 'iex' ? 900 : 41_000_000)));
    }));
    try {
      const client = alpaca();
      await client.quotes(['AAPL']);
      await new Promise((r) => setTimeout(r));
      const [q] = await client.quotes(['AAPL']);
      expect(q.v).toBe(41_000_000);
      expect(asked.filter((f) => f === 'delayed_sip')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('dividends and splits', () => {
  it('reads every page of corporate actions, oldest first', async () => {
    const pages = [
      { corporate_actions: { cash_dividends: [{ symbol: 'AAPL', ex_date: '2026-08-11', rate: 0.26, payable_date: '2026-08-14' }], forward_splits: [{ symbol: 'AAPL', ex_date: '2020-08-31', old_rate: 1, new_rate: 4 }] }, next_page_token: 'p2' },
      { corporate_actions: { cash_dividends: [{ symbol: 'AAPL', ex_date: '2026-05-12', rate: 0.26, special: true }], reverse_splits: [] }, next_page_token: null },
    ];
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (new URL(url).pathname === '/v2/stocks/bars') {
        return new Response(JSON.stringify({ bars: { AAPL: [{ t: '2016-10-24T04:00:00Z', o: 1, h: 1, l: 1, c: 1, v: 1 }] } }));
      }
      urls.push(url);
      return new Response(JSON.stringify(pages[urls.length - 1]));
    }));
    try {
      const client = alpaca();
      expect(await client.actions('AAPL')).toEqual({
        dividends: [
          { d: '2026-05-12', a: 0.26, pay: undefined, special: true },
          { d: '2026-08-11', a: 0.26, pay: '2026-08-14' },
        ],
        splits: [{ d: '2020-08-31', from: 1, to: 4 }],
      });
      expect(new URL(urls[1]).searchParams.get('page_token')).toBe('p2');
      await client.actions('AAPL');
      expect(urls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leave out what a reused ticker\'s earlier security paid before this listing\'s first bar', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const body =
        new URL(url).pathname === '/v2/stocks/bars'
          ? { bars: { SPCX: [{ t: '2026-06-12T04:00:00Z', o: 150, h: 176, l: 149, c: 161, v: 1 }] } }
          : { corporate_actions: { cash_dividends: [{ symbol: 'SPCX', ex_date: '2025-12-16', rate: 3.1 }, { symbol: 'SPCX', ex_date: '2026-06-12', rate: 0.1 }] } };
      return new Response(JSON.stringify(body));
    }));
    try {
      const client = alpaca();
      expect((await client.actions('SPCX')).dividends.map((d) => d.d)).toEqual(['2026-06-12']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('asks once for many tickers, and keeps the answers for each', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      asked.push(u.pathname);
      const body =
        u.pathname === '/v2/stocks/bars'
          ? u.searchParams.has('page_token')
            ? { bars: { NVDA: [{ t: '2024-01-01T05:00:00Z' }] } }
            : { bars: { AAPL: [{ t: '2016-01-01T05:00:00Z' }] }, next_page_token: 'more' }
          : { corporate_actions: { forward_splits: [
              { symbol: 'AAPL', ex_date: '2020-08-31', old_rate: 1, new_rate: 4 },
              { symbol: 'NVDA', ex_date: '2021-07-20', old_rate: 1, new_rate: 4 },
              { symbol: 'NVDA', ex_date: '2024-06-10', old_rate: 1, new_rate: 10 },
            ] } };
      return new Response(JSON.stringify(body));
    }));
    try {
      const client = alpaca();
      const found = await client.actionsMany(['AAPL', 'NVDA']);
      expect(found.map((r) => (r.status === 'fulfilled' ? r.value.splits[0].to : 0))).toEqual([4, 10]);
      expect(asked).toHaveLength(3);
      await client.actions('NVDA');
      await client.actionsMany(['AAPL', 'NVDA']);
      expect(asked).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('news text', () => {
  it('turns HTML fragments into plain text', () => {
    expect(plainText('Big Short&#39;s <b>Eisman</b> &amp; co. &#x2014;\n  warns &lt;now&gt;')).toBe("Big Short's Eisman & co. — warns <now>");
    expect(plainText('&bogus; &#0;')).toBe('&bogus; &#0;');
  });
});

describe('watchlist prices', () => {
  it('fetches a symbol asked for during a poll as soon as that poll ends', async () => {
    const { StockHub } = await import('./hub.ts');
    const asked: string[][] = [];
    let release = () => {};
    const client = {
      quotes: vi.fn(async (symbols: string[]) => {
        asked.push(symbols);
        if (asked.length === 1) {
          await new Promise<void>((r) => (release = r));
        }
        return symbols.map((s) => ({ s, p: 10, pc: 9 }));
      }),
      extendedPart: () => undefined,
    };
    const config = { keyId: 'k', secret: 's', feed: 'iex' as const, dataUrl: '', tradingUrl: '', streamUrl: '', streamLimit: 30 };
    const hub = new StockHub(client as never, config);
    hub.problem = 'no stream in tests';
    const got: string[] = [];
    hub.add({ chart: new Set(), watch: new Set(['AAPL']), send: () => {} });
    hub.add({ chart: new Set(), watch: new Set(['SMH']), send: (_e, data) => got.push(...(data as { s: string }[]).map((q) => q.s)) });
    release();
    await vi.waitFor(() => expect(got).toContain('SMH'), { timeout: 1000 });
    expect(asked).toEqual([['AAPL'], ['AAPL', 'SMH']]);
    hub.close();
  });

  it('moves a chart\u2019s forming bar with each new overnight price, as a trade of no volume', async () => {
    let night = 1000;
    const client = {
      quotes: vi.fn(async (symbols: string[]) =>
        symbols.map((s) => (s === 'RKLB' ? { s, p: 64.2, pc: 64, t: night, x: 'overnight' as const, dl: 1 as const } : { s, p: 10, pc: 9 })),
      ),
      extendedPart: () => undefined,
    };
    const config = { keyId: 'k', secret: 's', feed: 'iex' as const, dataUrl: '', tradingUrl: '', streamUrl: '', streamLimit: 30 };
    const { StockHub } = await import('./hub.ts');
    const hub = new StockHub(client as never, config);
    hub.problem = 'no stream in tests';
    const trades: unknown[] = [];
    hub.add({ chart: new Set(['RKLB']), watch: new Set(['AAPL']), send: (e, data) => e === 'trades' && trades.push(...(data as unknown[])) });
    await vi.waitFor(() => expect(trades).toEqual([{ s: 'RKLB', p: 64.2, v: 0, t: 1000 }]), { timeout: 1000 });
    await vi.waitFor(() => expect(client.quotes.mock.calls.length).toBeGreaterThan(1), { timeout: 3000 });
    expect(trades).toHaveLength(1);
    night = 2000;
    await vi.waitFor(() => expect(trades).toHaveLength(2), { timeout: 3000 });
    hub.close();
  });

  it('drops a poll’s answer for a symbol nothing watches any more', async () => {
    let release = () => {};
    const client = {
      quotes: vi.fn(async (symbols: string[]) => {
        await new Promise<void>((r) => (release = r));
        return symbols.map((s) => ({ s, p: 10, pc: 9 }));
      }),
      extendedPart: () => undefined,
    };
    const config = { keyId: 'k', secret: 's', feed: 'iex' as const, dataUrl: '', tradingUrl: '', streamUrl: '', streamLimit: 30 };
    const { StockHub } = await import('./hub.ts');
    const hub = new StockHub(client as never, config);
    hub.problem = 'no stream in tests';
    const gone = { chart: new Set<string>(), watch: new Set(['AAPL']), send: () => {} };
    hub.add(gone);
    hub.remove(gone);
    release();
    await new Promise((r) => setTimeout(r));
    const got: unknown[] = [];
    client.quotes.mockImplementation(() => new Promise(() => {}));
    hub.add({ chart: new Set(), watch: new Set(['AAPL']), send: (_e, data) => got.push(data) });
    expect(got).toEqual([]);
    hub.close();
  });

  it('doesn’t replay a price nothing has kept up to date', async () => {
    let price = 10;
    const client = {
      quotes: vi.fn(async (symbols: string[]) => symbols.map((s) => ({ s, p: price, pc: 9 }))),
      extendedPart: () => undefined,
    };
    const config = { keyId: 'k', secret: 's', feed: 'iex' as const, dataUrl: '', tradingUrl: '', streamUrl: '', streamLimit: 30 };
    const { StockHub } = await import('./hub.ts');
    const hub = new StockHub(client as never, config);
    hub.problem = 'no stream in tests';
    const first: number[] = [];
    const listener = { chart: new Set<string>(), watch: new Set(['AAPL']), send: (_e: string, data: unknown) => first.push((data as { p: number }[])[0].p) };
    hub.add(listener);
    await vi.waitFor(() => expect(first).toEqual([10]), { timeout: 1000 });
    hub.remove(listener);
    price = 20;
    const later: number[] = [];
    hub.add({ chart: new Set(), watch: new Set(['AAPL']), send: (_e, data) => later.push((data as { p: number }[])[0].p) });
    await vi.waitFor(() => expect(later.length).toBeGreaterThan(0), { timeout: 1000 });
    expect(later).toEqual([20]);
    hub.close();
  });
});
