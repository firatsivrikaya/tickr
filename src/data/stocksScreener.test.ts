import { describe, expect, it, vi } from 'vitest';
import type { WireScreener, WireScreenerRow } from '../../shared/stocks';
import { startStocksScreener, usScreenerRow } from './stocksScreener';
import type { ConnectionState } from './types';

const wire = (s: string, p: number, pc: number, h: number, l: number, dv: number, lists: WireScreenerRow['lists']): WireScreenerRow => ({
  s,
  x: 'NASDAQ',
  n: `${s} Inc.`,
  p,
  pc,
  h,
  l,
  dv,
  lists,
});

describe('usScreenerRow', () => {
  it('derives change, percent and range position from the snapshot', () => {
    // 343.46 against 342.00: +1.46, +0.4269%; in a 340.46–347.82 range that is 3.00 / 7.36 ≈ 0.4076 of the way up.
    const row = usScreenerRow(wire('AAPL', 343.46, 342, 347.82, 340.46, 20_700_000_000, ['active']));
    expect(row.id).toBe('NASDAQ:AAPL');
    expect(row.quote).toBe('NASDAQ');
    expect(row.change).toBeCloseTo(1.46, 10);
    expect(row.changePct).toBeCloseTo(0.426900584795, 9);
    expect(row.range).toBeCloseTo(0.407608695652, 9);
    expect(row.volumeUsd).toBe(20_700_000_000);
    expect(row.lists).toEqual(['active']);
  });

  it('reports no change when there is no previous close', () => {
    expect(usScreenerRow(wire('NEW', 10, 0, 11, 9, 1, ['gainers'])).changePct).toBe(0);
  });
});

describe('startStocksScreener', () => {
  function harness(responses: (WireScreener | number)[], nowMs: number) {
    const timers: { fn: () => void; ms: number }[] = [];
    const states: ConnectionState[] = [];
    const seen: number[] = [];
    const fetch = vi.fn(async () => {
      const next = responses.shift()!;
      return typeof next === 'number' ? new Response('{}', { status: next }) : new Response(JSON.stringify(next), { status: 200 });
    });
    const stop = startStocksScreener(
      { fetch, url: '/api/us/screener', now: () => nowMs, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: () => {} },
      (rows) => seen.push(rows.length),
      (s) => states.push(s),
    );
    const flush = () => new Promise((r) => setTimeout(r, 0));
    return { timers, states, seen, stop, flush, fetch };
  }
  const now = Date.parse('2026-10-19T15:00:00Z');
  const data = (asOf: number): WireScreener => ({ asOf, delayedMinutes: 15, rows: [wire('A', 1, 1, 1, 1, 1, ['active'])] });

  it('polls every 30 seconds while trades are recent', async () => {
    const h = harness([data(now - 16 * 60_000)], now);
    await h.flush();
    expect(h.seen).toEqual([1]);
    expect(h.states).toEqual(['connecting', 'open']);
    expect(h.timers.map((t) => t.ms)).toEqual([30_000]);
  });

  it('slows to five minutes once the market has closed', async () => {
    const h = harness([data(now - 2 * 86_400_000)], now);
    await h.flush();
    expect(h.timers.map((t) => t.ms)).toEqual([300_000]);
  });

  it('backs off after failures and recovers', async () => {
    const h = harness([503, 503, data(now)], now);
    await h.flush();
    h.timers.shift()!.fn();
    await h.flush();
    h.timers.shift()!.fn();
    await h.flush();
    expect(h.states).toEqual(['connecting', 'closed', 'closed', 'open']);
    expect(h.fetch).toHaveBeenCalledTimes(3);
    expect(h.seen).toEqual([1]);
  });

  it('reports the newest trade time, feed delay and the market time zone', async () => {
    const infos: unknown[] = [];
    const fetch = async () => new Response(JSON.stringify(data(now - 60_000)), { status: 200 });
    startStocksScreener({ fetch, url: '/s', now: () => now, setTimeout: () => 0, clearTimeout: () => {} }, (_r, _c, info) =>
      infos.push(info),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(infos).toEqual([{ asOf: now - 60_000, delayedMinutes: 15, timeZone: 'America/New_York' }]);
  });

  it('stops delivering after unsubscribe', async () => {
    const h = harness([data(now)], now);
    h.stop();
    await h.flush();
    expect(h.seen).toEqual([]);
  });
});
