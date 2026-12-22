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

  it('reads a shorter page of older bars from a longer one up to the same moment', async () => {
    const { history, calls } = fake();
    const endTime = NOW - 200 * HOUR;
    const long = await history.candles('SPX', '1h', { limit: 500, endTime });
    const short = await history.candles('SPX', '1h', { limit: 100, endTime });
    expect(calls).toHaveLength(1);
    expect(short).toEqual(long!.slice(-100));
  });

  it('counts only the bars that came back, so short answers leave room for more in the background', async () => {
    const history = new PerpHistory((async () => new Response('[]')) as unknown as typeof fetch, () => NOW);
    for (let i = 0; i < 10; i++) {
      expect(await history.candles('SPX', '1h', { limit: 5000, endTime: NOW - i * HOUR, background: true })).toEqual([]);
    }
  });

  it('waits instead of going over the weight budget', async () => {
    const { history, calls, clock } = fake();
    const per = candleWeight(5000);
    const n = Math.floor(1000 / per) + 2;
    await Promise.all(Array.from({ length: n }, (_, i) => history.candles(PERPS[i], '1h', { limit: 5000 })));
    expect(calls).toHaveLength(n);
    expect(clock.now - NOW).toBeGreaterThanOrEqual(60_000);
  });

  describe('asked for by a page', () => {
    function slow() {
      const clock = { now: NOW };
      const coins: string[] = [];
      const wake: (() => void)[] = [];
      const fetchFn = (async (_url: string, init: RequestInit) => {
        const { coin, startTime, endTime } = JSON.parse(String(init.body)).req;
        coins.push(coin);
        const count = Math.round((endTime - startTime) / HOUR);
        return Response.json(Array.from({ length: count }, (_, i) => ({ t: startTime + i * HOUR, o: '1', h: '1', l: '1', c: '1', v: '1' })));
      }) as unknown as typeof fetch;
      const history = new PerpHistory(fetchFn, () => clock.now, () => new Promise<void>((resolve) => wake.push(resolve)));
      const settle = () => new Promise((r) => setTimeout(r));
      const pass = async (ms: number) => {
        clock.now += ms;
        wake.splice(0).forEach((resolve) => resolve());
        await settle();
      };
      const spend = () => Promise.all(Array.from({ length: 9 }, (_, i) => history.candles(PERPS[i], '1h', { limit: 5000 })));
      return { history, coins, pass, spend, settle };
    }

    it('answers when to come back while the budget is spent, and with the bars once there are some', async () => {
      const { history, coins, pass, spend } = slow();
      await spend();
      const answer = await history.ask(PERPS[10], '1h', { limit: 5000 });
      expect(answer).toEqual({ retryMs: 4000 });
      expect(await history.ask(PERPS[10], '1h', { limit: 5000 })).toEqual({ retryMs: 4000 });
      const before = coins.length;
      await history.ask(PERPS[10], '1h', { limit: 5000 });
      await pass(61_000);
      expect(coins.length).toBe(before);
      const again = await history.ask(PERPS[10], '1h', { limit: 5000 });
      expect(again).toHaveLength(5000);
      expect(coins.length).toBe(before + 1);
    });

    it('keeps the place of a chart that keeps asking', async () => {
      const { history, coins, pass, spend } = slow();
      await spend();
      const before = coins.length;
      let answer = await history.ask(PERPS[10], '1h', { limit: 5000 });
      for (let i = 0; i < 7 && !Array.isArray(answer); i++) {
        await pass(9_000);
        answer = await history.ask(PERPS[10], '1h', { limit: 5000 });
      }
      expect(answer).toHaveLength(5000);
      expect(coins.length).toBe(before + 1);
    });

    it('gives up the turn of a chart nobody asks about any more, but not of an alert waiting for its bars', async () => {
      const { history, coins, pass, spend } = slow();
      await spend();
      await history.ask(PERPS[10], '1h', { limit: 5000 });
      const alert = history.candles(PERPS[11], '1h', { limit: 5000 });
      const before = coins.length;
      await pass(61_000);
      await alert;
      expect(coins.length).toBe(before + 1);
    });
  });

  it('asks once for bars that had to wait longer than they are kept', async () => {
    const { history, calls } = fake();
    await Promise.all(Array.from({ length: 9 }, (_, i) => history.candles(PERPS[i], '1h', { limit: 5000 })));
    const late = history.candles(PERPS[10], '1h', { limit: 5000 });
    await late;
    const before = calls.length;
    await history.candles(PERPS[10], '1h', { limit: 5000 });
    expect(calls).toHaveLength(before);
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
