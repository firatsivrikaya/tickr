import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BistDaily } from './bist.ts';
import { flushAll } from './jsonFile.ts';
import { zipOf } from './zipFixture.ts';

const day = (d: number) => Date.UTC(2026, 9, d);
const history = {
  ok: true,
  value: [
    { HGDG_TARIH: '21-10-2026', END_DEGER: 11577.12, DD_DEGER: 49.6 },
    { HGDG_TARIH: '22-10-2026', END_DEGER: 11220.37, DD_DEGER: 49.6 },
    { HGDG_TARIH: '23-10-2026', END_DEGER: 11117, DD_DEGER: 50 },
  ],
};
const HEADER =
  'KAYIT SIRA;ENDEKS KODU;ENDEKSLER;ENDEKSLERIN INGILIZCE ISIMLERI;KUR TURU;TARIH;KAPANIS;ACILIS;EN DUSUK;EN YUKSEK\r\n' +
  'ORDER;INDEX CODE;x;x;x;DATE;CLOSING VALUE;OPEN VALUE;LOWEST VALUE;HIGHEST VALUE\r\n';
const XU030 = '7;XU030;BIST 30;BIST 30;TRY;23/10/2026;13874.24;14034.3;13369.51;14048.16\r\n';
const official = zipOf({
  'FiyatEndeksleri_PriceIndices.csv': HEADER + '1;XU100;BIST 100;BIST 100;TRY;23/10/2026;11116.99;11234.39;10707.18;11245.06\r\n' + XU030,
});

const dirs: string[] = [];
afterEach(async () => {
  await flushAll();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const dataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tickr-bist-'));
  dirs.push(dir);
  return dir;
};

const sources = (up = true, file = official): typeof fetch =>
  (async (url: string | URL | Request) => {
    if (!up) {
      throw new TypeError('offline');
    }
    return String(url).includes('isyatirim') ? Response.json(history) : new Response(new Uint8Array(file));
  }) as typeof fetch;

describe('BIST 100 daily', () => {
  it("charts a day by its history close when the official file has no BIST 100 row", async () => {
    const bars = await new BistDaily(dataDir(), sources(true, zipOf({ 'FiyatEndeksleri_PriceIndices.csv': HEADER + XU030 }))).bars('XU100');
    expect(bars[2]).toMatchObject({ t: day(23), o: 11220.37, h: 11220.37, l: 11117, c: 11117 });
  });

  it('charts the history by its closes, and a day the exchange published by its own bar', async () => {
    const bist = new BistDaily(dataDir(), sources());
    const bars = await bist.bars('XU100');
    expect(bars.map((b) => b.t)).toEqual([day(21), day(22), day(23)]);
    expect(bars[1]).toMatchObject({ o: 11577.12, h: 11577.12, l: 11220.37, c: 11220.37 });
    expect(bars[2]).toMatchObject({ o: 11234.39, h: 11245.06, l: 10707.18, c: 11116.99 });
  });

  it("gives the dollar series as the index over that day's rate", async () => {
    const bars = await new BistDaily(dataDir(), sources()).bars('XU100USD');
    expect(bars[0].c).toBeCloseTo(11577.12 / 49.6);
    expect(bars[2]).toMatchObject({ o: 11234.39 / 50, c: 11116.99 / 50 });
  });

  it('keeps every day it has seen, so a restart charts them with both sources down', async () => {
    const dir = dataDir();
    await new BistDaily(dir, sources()).bars('XU100');
    await flushAll();
    const later = await new BistDaily(dir, sources(false)).bars('XU100');
    expect(later.map((b) => b.c)).toEqual([11577.12, 11220.37, 11116.99]);
    await expect(new BistDaily(dataDir(), sources(false)).bars('XU100')).rejects.toThrow('No BIST data yet');
    await expect(new BistDaily(dir, sources(false)).bars('XU030')).rejects.toThrow('Unknown series');
  });
});
