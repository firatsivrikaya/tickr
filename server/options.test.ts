import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createStocksApi } from './api.ts';
import { OptionsDesk, parseContract } from './options.ts';

// A Tuesday, 11:35 in New York.
const NOW = Date.parse('2026-12-15T16:35:00Z');
const TODAY_BAR = '2026-12-15T05:00:00Z';
const YESTERDAY_BAR = '2026-12-14T05:00:00Z';

const contract = (expiry: string, type: string, strike: number, oi: string | null = '10', root = 'AAPL') => ({
  expiration_date: expiry,
  root_symbol: root,
  type,
  strike_price: String(strike),
  open_interest: oi,
  open_interest_date: oi === null ? null : '2026-12-11',
});

const occ = (expiry: string, side: 'C' | 'P', strike: number, root = 'AAPL') =>
  `${root}${expiry.slice(2).replaceAll('-', '')}${side}${String(strike * 1000).padStart(8, '0')}`;

function desk(answer: (url: URL) => unknown, now = NOW) {
  const asked: { url: URL; background: boolean }[] = [];
  const get = async (url: string, background: boolean) => {
    asked.push({ url: new URL(url), background });
    return answer(new URL(url));
  };
  return { asked, desk: new OptionsDesk({ dataUrl: 'https://d.test', tradingUrl: 'https://t.test' }, get as never, () => now) };
}

const NEAR = '2026-12-18';
const FAR = '2027-01-15';
const contracts = [100, 105, 110].flatMap((k) => [NEAR, FAR].flatMap((d) => [contract(d, 'call', k), contract(d, 'put', k, k === 105 ? '7' : null)]));

describe('parseContract', () => {
  it('reads the day, side and strike out of the symbol', () => {
    expect(parseContract('AAPL261218P00332500')).toEqual({ root: 'AAPL', expiry: '2026-12-18', side: 'put', strike: 332.5 });
    expect(parseContract('nonsense')).toBeNull();
  });
});

describe('an options chain', () => {
  it('opens on the nearest expiration and asks for that one alone', async () => {
    const { asked, desk: d } = desk((url) =>
      url.pathname.includes('contracts') ? { option_contracts: contracts } : { snapshots: { [occ(NEAR, 'C', 105)]: { latestQuote: { bp: 1, ap: 1.2 } } } },
    );
    const chain = await d.chain('AAPL', null);
    expect(chain.expiries).toEqual([NEAR, FAR]);
    expect(chain.expiry).toBe(NEAR);
    expect(asked).toHaveLength(2);
    expect(asked[1].url.searchParams.get('expiration_date')).toBe(NEAR);
    expect(asked[1].url.searchParams.get('feed')).toBe('indicative');
    await d.chain('AAPL', NEAR);
    expect(asked).toHaveLength(2);
  });

  it('counts only the latest session’s trades as volume, and leaves what Alpaca doesn’t know empty', async () => {
    const { desk: d } = desk((url) =>
      url.pathname.includes('contracts')
        ? { option_contracts: contracts }
        : {
            snapshots: {
              [occ(NEAR, 'C', 105)]: { dailyBar: { t: TODAY_BAR, v: 40 }, impliedVolatility: 0.3 },
              [occ(NEAR, 'P', 105)]: { dailyBar: { t: YESTERDAY_BAR, v: 900 }, latestTrade: { p: 2, t: '2026-12-14T20:00:00Z' } },
              [occ(NEAR, 'P', 110)]: {},
            },
          },
    );
    const { rows, session, openInterestDay } = await d.chain('AAPL', NEAR);
    expect([session, openInterestDay]).toEqual(['2026-12-15', '2026-12-11']);
    expect(rows[0]).toMatchObject({ strike: 105, call: { volume: 40, openInterest: 10, iv: 0.3 }, put: { volume: 0, openInterest: 7, last: 2 } });
    expect(rows[1].put?.openInterest).toBeUndefined();
    expect(rows[1].put?.iv).toBeUndefined();
  });

  it('follows every page', async () => {
    const { desk: d } = desk((url) => {
      if (url.pathname.includes('contracts')) {
        return url.searchParams.get('page_token') ? { option_contracts: [contract(FAR, 'call', 100)] } : { option_contracts: [contract(NEAR, 'call', 100)], next_page_token: 'b' };
      }
      return url.searchParams.get('page_token')
        ? { snapshots: { [occ(NEAR, 'C', 105)]: {} } }
        : { snapshots: { [occ(NEAR, 'C', 100)]: {} }, next_page_token: 'b' };
    });
    const chain = await d.chain('AAPL', null);
    expect(chain.expiries).toEqual([NEAR, FAR]);
    expect(chain.rows.map((r) => r.strike)).toEqual([100, 105]);
  });

  it('leaves out contracts a split or merger changed', async () => {
    const { desk: d } = desk((url) =>
      url.pathname.includes('contracts')
        ? { option_contracts: [contract(NEAR, 'call', 100), contract(FAR, 'call', 3, '5', 'AAPL1')] }
        : { snapshots: { [occ(NEAR, 'C', 100)]: {}, [occ(NEAR, 'C', 3, 'AAPL1')]: {} } },
    );
    const chain = await d.chain('AAPL', null);
    expect(chain.expiries).toEqual([NEAR]);
    expect(chain.rows.map((r) => r.strike)).toEqual([100]);
  });

  it('matches a share class, whose contracts drop the dot', async () => {
    const { desk: d } = desk((url) =>
      url.pathname.includes('contracts')
        ? { option_contracts: [contract(NEAR, 'call', 500, '1', 'BRKB')] }
        : { snapshots: { [occ(NEAR, 'C', 500, 'BRKB')]: {} } },
    );
    expect((await d.chain('BRK.B', null)).rows).toHaveLength(1);
  });

  it('is empty for a stock without options and refuses a day nothing expires', async () => {
    const { asked, desk: d } = desk(() => ({ option_contracts: [] }));
    expect(await d.chain('NONE', null)).toMatchObject({ expiries: [], expiry: null, rows: [] });
    expect(asked).toHaveLength(1);
    const { desk: other } = desk(() => ({ option_contracts: contracts }));
    await expect(other.chain('AAPL', '2026-12-17')).rejects.toThrow('No options expire that day');
  });

  it('passes over an expiration whose trading has ended', async () => {
    const evening = Date.parse('2026-12-18T22:00:00Z');
    const { desk: d } = desk((url) => (url.pathname.includes('contracts') ? { option_contracts: contracts } : { snapshots: {} }), evening);
    expect((await d.chain('AAPL', null)).expiry).toBe(FAR);
  });
});

describe('options on the day they expire', () => {
  const today = '2026-12-15';
  const quote = (bp: number, ap: number) => ({ latestQuote: { bp, ap } });
  const snapshots = {
    [occ(today, 'C', 100)]: quote(1.4, 1.6),
    [occ(today, 'P', 100)]: quote(0.9, 1.1),
    [occ(today, 'C', 110)]: quote(0, 0.01),
    [occ(NEAR, 'C', 100)]: quote(3, 3.2),
  };
  const listed = [contract(today, 'call', 100), contract(today, 'put', 100), contract(today, 'call', 110), contract(NEAR, 'call', 100)];
  const answer = (url: URL) => {
    if (url.pathname.includes('contracts')) {
      return { option_contracts: listed };
    }
    const only = url.searchParams.get('expiration_date');
    return { snapshots: Object.fromEntries(Object.entries(snapshots).filter(([s]) => !only || parseContract(s)?.expiry === only)) };
  };

  it('get a volatility and greeks from their quotes, marked as tickr’s own', async () => {
    const { rows } = await desk(answer).desk.chain('AAPL', today);
    const { call, put } = rows[0];
    expect(call?.computed && put?.computed).toBe(true);
    expect(call?.iv).toBeCloseTo(put!.iv!, 4);
    expect(call!.delta! - put!.delta!).toBeCloseTo(1, 4);
    expect(rows[1].call).toMatchObject({ iv: undefined, computed: undefined });
  });

  it('count in the outlook, while a later expiration without a volatility doesn’t', async () => {
    const { points } = await desk(answer).desk.outlook('AAPL', 30, 100);
    expect(points).toMatchObject([{ expiry: today, computed: true }]);
  });
});

describe('the outlook', () => {
  const snapshots = {
    [occ(NEAR, 'C', 105)]: { impliedVolatility: 0.3, dailyBar: { t: TODAY_BAR, v: 5 } },
    [occ(NEAR, 'P', 105)]: { impliedVolatility: 0.4, dailyBar: { t: TODAY_BAR, v: 6 } },
    [occ(NEAR, 'C', 110)]: { impliedVolatility: 0.9, dailyBar: { t: TODAY_BAR, v: 7 } },
    [occ(FAR, 'C', 105)]: { dailyBar: { t: TODAY_BAR, v: 8 } },
    [occ(FAR, 'C', 110)]: { impliedVolatility: 0.25, dailyBar: { t: TODAY_BAR, v: 9 } },
  };
  const answer = (url: URL) => (url.pathname.includes('contracts') ? { option_contracts: contracts } : { snapshots });

  it('takes each expiration’s volatility from the strike nearest the price that has one', async () => {
    const { asked, desk: d } = desk(answer);
    const { points, strikes } = await d.outlook('AAPL', 60, 104.2);
    expect(points).toEqual([{ expiry: NEAR, iv: 0.35 }, { expiry: FAR, iv: 0.25 }]);
    expect(strikes.find((s) => s.strike === 105)).toEqual({ strike: 105, callVolume: 13, putVolume: 6, callInterest: 20, putInterest: 14 });
    expect(asked).toHaveLength(2);
    expect(Object.fromEntries(asked[1].url.searchParams)).toMatchObject({
      expiration_date_gte: NEAR,
      expiration_date_lte: FAR,
      strike_price_gte: '100',
      strike_price_lte: '110',
    });
  });

  it('keeps to the horizon, and to one expiration for the nearest', async () => {
    const { desk: d } = desk(answer);
    expect((await d.outlook('AAPL', 30, 105)).points.map((p) => p.expiry)).toEqual([NEAR]);
    expect((await d.outlook('AAPL', 0, 105)).points.map((p) => p.expiry)).toEqual([NEAR]);
    await expect(d.outlook('AAPL', 31, 105)).rejects.toThrow('Invalid horizon');
  });
});

describe('/api/us/options', () => {
  it('turns a background refresh away while Alpaca’s budget is in use', async () => {
    const outlook = vi.fn(async () => ({ points: [], strikes: [], session: null, openInterestDay: null }));
    const api = createStocksApi({} as never, { busy: true, options: { outlook } } as never, {} as never);
    const ask = async (query: string) => {
      const res = { writeHead: vi.fn(() => res), end: vi.fn() };
      await api({ method: 'GET', url: `/api/us/options/outlook?symbol=AAPL&horizon=30&price=100${query}` } as IncomingMessage, res as unknown as ServerResponse);
      return (res.writeHead.mock.calls as unknown as [number][])[0][0];
    };
    expect(await ask('&background=1')).toBe(204);
    expect(outlook).not.toHaveBeenCalled();
    expect(await ask('')).toBe(200);
    expect(outlook).toHaveBeenCalledWith('AAPL', 30, 100, false);
  });
});
