import { describe, expect, it } from 'vitest';
import { INDICES } from '../src/data/indices.ts';
import { candleWeight, PerpHistory } from './perpHistory.ts';

const PERPS = INDICES.flatMap((i) => (i.perp ? [i.ticker] : []));

const NOW = Date.parse('2026-10-20T12:00:00Z');
const HOUR = 3_600_000;

function fake(statuses: number[] = []) {
  const clock = { now: NOW };
  const calls: { coin: string; startTime: number; endTime: number }[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body)).req;
    calls.push(req);
    const status = statuses.shift() ?? 200;
    if (status !== 200) {
      return new Response('', { status });
    }
    const rows = [];
    for (let t = Math.ceil(req.startTime / HOUR) * HOUR; t <= req.endTime; t += HOUR) {
      rows.push({ t, o: '1', h: '2', l: '0.5', c: '1.5', v: '3' });
    }
    return new Response(JSON.stringify(rows));
  }) as unknown as typeof fetch;
  const sleep = async (ms: number) => {
    clock.now += ms;
  };
  return { history: new PerpHistory(fetchFn, () => clock.now, sleep), calls, clock };
}

describe('index perp history', () => {
  it('shares the latest bars between requests that arrive together, smaller ones included', async () => {
    const { history, calls } = fake();
    const [a, b] = await Promise.all([history.candles('SPX', '1h', { limit: 500 }), history.candles('SPX', '1h', { limit: 100 })]);
    expect(calls).toHaveLength(1);
    expect(a).toHaveLength(500);
    expect(b).toHaveLength(100);
    expect(b![99]).toEqual(a![499]);
  });

  it('asks again once the latest bars are 15 seconds old, but keeps settled history for an hour', async () => {
    const { history, calls, clock } = fake();
    await history.candles('SPX', '1h', { limit: 100 });
    await history.candles('SPX', '1h', { limit: 100, endTime: NOW - 200 * HOUR });
    clock.now += 20_000;
    await history.candles('SPX', '1h', { limit: 100 });
    await history.candles('SPX', '1h', { limit: 100, endTime: NOW - 200 * HOUR });
    expect(calls).toHaveLength(3);
  });

  it('waits instead of going over the weight budget', async () => {
    const { history, calls, clock } = fake();
    const per = candleWeight(5000);
    const n = Math.floor(1000 / per) + 2;
    await Promise.all(Array.from({ length: n }, (_, i) => history.candles(PERPS[i], '1h', { limit: 5000 })));
    expect(calls).toHaveLength(n);
    expect(clock.now - NOW).toBeGreaterThanOrEqual(60_000);
  });

  it('declines background requests while the budget is busy', async () => {
    const { history } = fake();
    expect(await history.candles(PERPS[11], '1h', { limit: 100, background: true })).toHaveLength(100);
    await Promise.all(Array.from({ length: 6 }, (_, i) => history.candles(PERPS[i], '1h', { limit: 5000 })));
    expect(history.candles(PERPS[10], '1h', { limit: 100, background: true })).toBeNull();
  });

  it('retries after a rate limit', async () => {
    const { history, calls } = fake([429]);
    expect(await history.candles('SPX', '1h', { limit: 10 })).toHaveLength(10);
    expect(calls).toHaveLength(2);
  });
});
