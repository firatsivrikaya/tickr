import { describe, expect, it, vi } from 'vitest';
import { CboeDaily } from './cboe.ts';

const day = (d: number) => Date.UTC(2026, 9, d);
const HISTORY = 'DATE,OPEN,HIGH,LOW,CLOSE\n10/22/2026,18.290000,20.310000,17.710000,19.030000\n10/23/2026,19.18,20.66,18.87,19.45\n';

describe('Cboe VIX', () => {
  it('charts the official daily bars alone, oldest first, from the history file and nothing else', async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request) => new Response(HISTORY));
    expect(await new CboeDaily(fetchFn as typeof fetch).bars('VIX')).toEqual([
      { t: day(22), o: 18.29, h: 20.31, l: 17.71, c: 19.03, v: 0 },
      { t: day(23), o: 19.18, h: 20.66, l: 18.87, c: 19.45, v: 0 },
    ]);
    expect(fetchFn.mock.calls.map(([url]) => String(url))).toEqual([
      'https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv',
    ]);
  });

  it('fails on a file without any bars, when Cboe refuses, and for any other series', async () => {
    const answering = (body: string, status = 200) => new CboeDaily((async () => new Response(body, { status })) as typeof fetch);
    await expect(answering('DATE,OPEN\nnonsense\n').bars('VIX')).rejects.toThrow('no data');
    await expect(answering('denied', 403).bars('VIX')).rejects.toThrow('Cboe: 403');
    await expect(answering(HISTORY).bars('SPX')).rejects.toThrow('Unknown series');
  });
});
