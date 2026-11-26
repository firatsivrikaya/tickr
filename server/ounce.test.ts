import { describe, expect, it } from 'vitest';
import { OunceDaily } from './ounce.ts';

const YEAR = 365.25 * 86_400_000;
const bar = (t: number, c: number) => ({ t, o: c - 1, h: c + 1, l: c - 2, c, v: 9_000_000 });

describe('ounce prices from the metal funds', () => {
  it('divides a GLD share by the gold left behind it after years of fees', async () => {
    const asked: string[] = [];
    const launch = Date.UTC(2004, 10, 18);
    const source = new OunceDaily(async (ticker) => {
      asked.push(ticker);
      return [bar(launch, 44), bar(launch + 10 * YEAR + 5 * 3_600_000, 100)];
    });
    const bars = await source.bars('GOLD');
    expect(asked).toEqual(['GLD']);
    // 0.1 oz at launch; ten years of a 0.4% fee leave 0.1 × e^-0.04 = 0.0960789 oz.
    expect(bars.map((b) => b.c)).toEqual([440, 1040.81]);
    expect(bars[1]).toMatchObject({ t: Date.UTC(2014, 10, 18), o: 1030.41, h: 1051.22, l: 1020, v: 0 });
  });

  it('prices silver from SLV, an ounce a share at launch and a 0.5% fee', async () => {
    const [b] = await new OunceDaily(async () => [bar(Date.UTC(2006, 3, 28) + 20 * YEAR, 30)]).bars('SILVER');
    expect(b.c).toBe(33.16);
  });

  it('fails without US stock data, without bars, and for any other metal', async () => {
    await expect(new OunceDaily(() => null).bars('GOLD')).rejects.toThrow('need US stock data');
    await expect(new OunceDaily(async () => []).bars('GOLD')).rejects.toThrow('No GLD bars');
    await expect(new OunceDaily(async () => []).bars('PLATINUM')).rejects.toThrow('Unknown series');
  });
});
