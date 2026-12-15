import { afterEach, describe, expect, it, vi } from 'vitest';
import { dividendYield, loadDividends, stockEvents } from './stockCalendar';

const now = Date.parse('2026-12-15T15:00:00Z');
const [KO, AAPL] = ['NYSE:KO', 'NASDAQ:AAPL'];
const quarter = { end: '2026-09-30', revenue: 1e9, netIncome: 1e8, eps: 1.2 };

afterEach(() => vi.unstubAllGlobals());

describe('stockEvents', () => {
  it('puts what is ahead first, soonest on top, then what has been, latest on top', () => {
    const { upcoming, past } = stockEvents(
      [KO, AAPL],
      {
        [KO]: [{ d: '2026-08-01', a: 0.5 }, { d: '2026-12-01', a: 0.5 }, { d: '2027-03-12', a: 0.5 }],
        [AAPL]: [{ d: '2026-12-15', a: 0.27 }],
      },
      { [AAPL]: [{ t: Date.parse('2026-10-29T20:30:00Z'), quarter }] },
      now,
    );
    expect(upcoming.map((e) => `${e.symbol} ${e.day}`)).toEqual(['NASDAQ:AAPL 2026-12-15', 'NYSE:KO 2027-03-12']);
    expect(past.map((e) => `${e.symbol} ${e.day}`)).toEqual(['NYSE:KO 2026-12-01', 'NASDAQ:AAPL 2026-10-29']);
  });

  it('places a report on its New York day and by the session', () => {
    const at = (time: string) => stockEvents([AAPL], {}, { [AAPL]: [{ t: Date.parse(time), quarter: null }] }, now).past[0];
    expect(at('2026-12-01T12:00:00Z')).toMatchObject({ day: '2026-12-01', earnings: { when: 'before' } });
    expect(at('2026-12-01T15:00:00Z')).toMatchObject({ earnings: { when: 'during' } });
    expect(at('2026-12-02T01:00:00Z')).toMatchObject({ day: '2026-12-01', earnings: { when: 'after' } });
  });

  it('gives a quarter’s figures to its results, not to what was filed ahead of them', () => {
    const shown = (releases: { t: number; quarter: typeof quarter }[]) =>
      stockEvents([AAPL], {}, { [AAPL]: releases }, now).past.map((e) => [e.day, e.earnings!.quarter?.end ?? null, e.earnings!.early]);
    const deliveries = Date.parse('2026-10-02T13:04:26Z');
    expect(shown([{ t: deliveries, quarter }, { t: Date.parse('2026-10-21T20:41:42Z'), quarter }])).toEqual([
      ['2026-10-21', '2026-09-30', false],
      ['2026-10-02', null, true],
    ]);
    expect(shown([{ t: deliveries, quarter: { ...quarter, end: '2026-06-30' } }])).toEqual([['2026-10-02', null, false]]);
  });
});

describe('dividendYield', () => {
  it('counts a year of regular dividends already gone ex', () => {
    const list = [{ d: '2025-12-01', a: 9 }, { d: '2026-03-01', a: 1 }, { d: '2026-06-01', a: 5, special: true }, { d: '2026-09-01', a: 1 }, { d: '2027-03-01', a: 1 }];
    expect(dividendYield(list, 50, now)).toBe(4);
    expect(dividendYield([], 50, now)).toBeNaN();
    expect(dividendYield(list, NaN, now)).toBeNaN();
  });
});

describe('loadDividends', () => {
  const answer = (routes: Record<string, unknown>) => {
    const fetched = vi.fn(async (url: string) => {
      const body = Object.entries(routes).find(([path]) => url.startsWith(path))?.[1];
      return body === undefined ? new Response('{}', { status: 502 }) : new Response(JSON.stringify(body));
    });
    vi.stubGlobal('fetch', fetched);
    return fetched;
  };

  it('asks nothing of a server without stock keys', async () => {
    const fetched = answer({ '/api/us/status': { configured: false } });
    expect(await loadDividends([AAPL], () => {})).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('gives each list to its symbol, and says when some couldn’t be read', async () => {
    const found = vi.fn();
    answer({ '/api/us/status': { configured: true }, '/api/us/dividends': { AAPL: [{ d: '2026-11-12', a: 0.27 }] } });
    expect(await loadDividends([AAPL, KO], found)).toBe(true);
    expect(found).toHaveBeenCalledWith({ [AAPL]: [{ d: '2026-11-12', a: 0.27 }] });
    answer({ '/api/us/status': { configured: true } });
    expect(await loadDividends([AAPL], found)).toBe(false);
  });
});
