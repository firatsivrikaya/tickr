import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CboeDaily, parseIntraday } from './cboe.ts';
import { flushAll } from './jsonFile.ts';

const day = (d: number) => Date.UTC(2026, 9, d);
const HISTORY = 'DATE,OPEN,HIGH,LOW,CLOSE\n10/22/2026,18.290000,20.310000,17.710000,19.030000\n10/23/2026,19.18,20.66,18.87,19.45\n';
const quote = (time: string, price = 21) => ({
  data: { current_price: price, open: 19.5, high: 20.8, low: 19.1, last_trade_time: time },
});

const cboe = (q: unknown, quoteUp = true, history = HISTORY) =>
  new CboeDaily((async (url: string | URL | Request) => {
    if (String(url).includes('quotes')) {
      return quoteUp ? Response.json(q) : new Response('down', { status: 503 });
    }
    return new Response(history);
  }) as typeof fetch);

describe('Cboe VIX', () => {
  it("charts the official daily bars, oldest first, and fails on a file without any", async () => {
    expect(await cboe(null, false).bars('VIX')).toEqual([
      { t: day(22), o: 18.29, h: 20.31, l: 17.71, c: 19.03, v: 0 },
      { t: day(23), o: 19.18, h: 20.66, l: 18.87, c: 19.45, v: 0 },
    ]);
    await expect(cboe(null, false, 'DATE,OPEN\nnonsense\n').bars('VIX')).rejects.toThrow('no data');
  });

  it("adds the session under way from the delayed quote, its high and low reaching the latest price", async () => {
    const bars = await cboe(quote('2026-10-26T10:30:00')).bars('VIX');
    expect(bars).toHaveLength(3);
    expect(bars[2]).toEqual({ t: day(26), o: 19.5, h: 21, l: 19.1, c: 21, v: 0 });
  });

  it('keeps the official bar once the history has the day, and charts without the quote', async () => {
    expect(await cboe(quote('2026-10-23T16:15:01')).bars('VIX')).toHaveLength(2);
    expect(await cboe({ data: { last_trade_time: '2026-10-26T10:30:00' } }).bars('VIX')).toHaveLength(2);
    await expect(cboe(null).bars('SPX')).rejects.toThrow('Unknown series');
  });
});

// Cboe's minute file for a session: a first minute before VIX has a value, then the minutes ending 09:32 and 09:33.
const session = (date: string, last = 20.4) => ({
  data: [
    { datetime: `${date}T09:31:00`, price: { open: 0, high: 0, low: 0, close: 0 } },
    { datetime: `${date}T09:32:00`, price: { open: 20.1, high: 20.3, low: 20.0, close: 20.2 } },
    { datetime: `${date}T09:33:00`, price: { open: 20.2, high: 20.5, low: 20.1, close: last } },
  ],
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function minutesSource(dir: string, answer: () => unknown, now: () => number) {
  return new CboeDaily((async () => {
    const body = answer();
    return body ? Response.json(body) : new Response('down', { status: 503 });
  }) as unknown as typeof fetch, dir, now);
}

describe('Cboe VIX minute bars', () => {
  it('dates each minute from its New York start, and skips the minute before VIX has a value', () => {
    // 09:31 New York on 5 November 2026 (EST) is 14:31 UTC.
    expect(parseIntraday(session('2026-11-05').data)).toEqual({
      day: '2026-11-05',
      bars: [
        { t: Date.UTC(2026, 10, 5, 14, 31), o: 20.1, h: 20.3, l: 20.0, c: 20.2, v: 0 },
        { t: Date.UTC(2026, 10, 5, 14, 32), o: 20.2, h: 20.5, l: 20.1, c: 20.4, v: 0 },
      ],
    });
    expect(parseIntraday([])).toBeNull();
  });

  it('keeps each session by its day, a later read of the day replacing it, and serves them after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-cboe-'));
    dirs.push(dir);
    let answer: unknown = session('2026-11-04');
    let now = 0;
    const cboe = minutesSource(dir, () => answer, () => now);
    expect(await cboe.minutes('VIX')).toHaveLength(2);
    answer = session('2026-11-05', 20.3);
    now += 60_000;
    await cboe.minutes('VIX');
    answer = session('2026-11-05', 21);
    now += 60_000;
    const bars = await cboe.minutes('VIX');
    expect(bars.map((b) => b.c)).toEqual([20.2, 20.4, 20.2, 21]);
    await flushAll();
    const restarted = minutesSource(dir, () => null, () => now);
    expect(await restarted.minutes('VIX')).toEqual(bars);
    await expect(restarted.minutes('SPX')).rejects.toThrow('Unknown series');
  });
});
