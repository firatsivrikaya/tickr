import { describe, expect, it, vi } from 'vitest';
import { EcbRates } from './ecb.ts';
import { zipOf } from './zipFixture.ts';

const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
// The ECB's rates for 2 January 2024, when ICE's DXY closed at 102.20.
const CSV =
  'Date,USD,JPY,BGN,GBP,SEK,CHF,CAD,KRW,\n' +
  '2024-01-03,1.0919,156.16,1.9558,0.8647,11.1915,0.9322,1.4574,1432.28,\n' +
  '2024-01-02,1.0956,155.68,1.9558,0.86645,11.1545,0.9305,1.4565,1438.78,\n' +
  '1999-01-04,1.1789,133.73,N/A,0.7111,9.4696,1.6168,1.8004,N/A,\n';

const rates = () => new EcbRates((async () => new Response(new Uint8Array(zipOf({ 'eurofxref-hist.csv': CSV })))) as unknown as typeof fetch);

describe('ECB rates', () => {
  it("builds the dollar index with ICE's formula", async () => {
    const bars = await rates().bars('DXY');
    expect(bars.find((b) => b.t === day('2024-01-02'))!.c).toBeCloseTo(102.1, 1);
  });

  it('gives each series oldest first, skipping days a currency was missing', async () => {
    const ecb = rates();
    expect((await ecb.bars('DXY')).map((b) => b.t)).toEqual([day('1999-01-04'), day('2024-01-02'), day('2024-01-03')]);
    const won = await ecb.bars('USDKRW');
    expect(won.map((b) => b.t)).toEqual([day('2024-01-02'), day('2024-01-03')]);
    expect(won[0].c).toBeCloseTo(1438.78 / 1.0956);
    expect(won[1]).toMatchObject({ o: won[0].c, c: 1432.28 / 1.0919 });
  });

  it('downloads the rates once for every series an hour', async () => {
    let now = 0;
    const fetchFn = vi.fn(async () => new Response(new Uint8Array(zipOf({ 'eurofxref-hist.csv': CSV }))));
    const ecb = new EcbRates(fetchFn as unknown as typeof fetch, () => now);
    expect(await ecb.bars('DXY')).toHaveLength(3);
    expect(await ecb.bars('USDKRW')).toHaveLength(2);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 61 * 60_000;
    await ecb.bars('DXY');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await expect(ecb.bars('toString')).rejects.toThrow('Unknown series');
  });

  it('tries again after a failed download', async () => {
    let up = false;
    const fetchFn = async () =>
      up ? new Response(new Uint8Array(zipOf({ 'eurofxref-hist.csv': CSV }))) : new Response('down', { status: 503 });
    const ecb = new EcbRates(fetchFn as unknown as typeof fetch);
    await expect(ecb.bars('DXY')).rejects.toThrow('ECB: 503');
    up = true;
    expect(await ecb.bars('DXY')).toHaveLength(3);
  });
});
