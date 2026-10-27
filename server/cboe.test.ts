import { describe, expect, it } from 'vitest';
import { CboeDaily } from './cboe.ts';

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
