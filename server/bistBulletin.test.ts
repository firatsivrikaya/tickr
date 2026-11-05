import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BistBulletin, parseBulletin } from './bistBulletin.ts';
import { flushAll } from './jsonFile.ts';
import { zipOf } from './zipFixture.ts';

const HEADER =
  'TARIH;ISLEM  KODU;BULTEN ADI;PAZAR GRUBU;SUSPENDED;ONCEKI;ACILIS;EN DUSUK;EN YUKSEK;KAPANIS;HACIM\r\n' +
  'TRADE DATE;INSTRUMENT SERIES CODE;INSTRUMENT NAME;MARKET SUB SEGMENT;SUSPENDED;PREVIOUS LAST PRICE;OPENING PRICE;LOWEST PRICE;HIGHEST PRICE;CLOSING PRICE;TOTAL TRADED VOLUME\r\n';
const OLD_HEADER =
  'TARIH;ISLEM  KODU;BULTEN ADI;OGLE;ACILIS;EN YUKSEK;EN DUSUK;KAPANIS;HACIM\r\n' +
  'TRADE DATE;INSTRUMENT SERIES CODE;INSTRUMENT NAME;MIDDAY PRICE;OPENING PRICE;HIGHEST PRICE;LOWEST PRICE;CLOSING PRICE;TOTAL TRADED VOLUME\r\n';

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const day = (d: number) => Date.UTC(2020, 2, d);
const bulletin = (t: number, close: number) =>
  zipOf({
    [`thb${iso(t).replaceAll('-', '')}1.csv`]:
      HEADER + `${iso(t)};AKBNK.E;AKBANK;;0;9;9.1;8.9;9.2;9;1000\r\n` + `${iso(t)};ZPX30.F;ZIRAAT BIST 30 BYF;;0;${close};${close - 0.5};${close - 1};${close + 1};${close};500\r\n`,
  });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const dataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tickr-bulletin-'));
  dirs.push(dir);
  return dir;
};

// An exchange that publishes every weekday but `closed`, and fails while `down`.
function exchange(closed: number[] = [], down = false) {
  const asked: string[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    const date = /thb(\d{4})(\d{2})(\d{2})1\.zip$/.exec(String(url))!;
    const t = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    asked.push(iso(t));
    if (down) {
      throw new TypeError('offline');
    }
    return closed.includes(t) ? new Response('Not found', { status: 404 }) : new Response(new Uint8Array(bulletin(t, 100 + new Date(t).getUTCDate())));
  }) as typeof fetch;
  return { fetchFn, asked };
}

describe('Borsa Istanbul fund bulletins', () => {
  it("charts each weekday from the fund's listing, and asks for no day it already knows", async () => {
    const dir = dataDir();
    const first = exchange([day(9)]);
    const bars = await new BistBulletin(dir, first.fetchFn, () => day(13) + 18 * 3600_000).bars('ZPX30');
    expect(bars.map((b) => iso(b.t))).toEqual(['2020-03-02', '2020-03-03', '2020-03-04', '2020-03-05', '2020-03-06', '2020-03-10', '2020-03-11', '2020-03-12', '2020-03-13']);
    expect(bars[0]).toEqual({ t: day(2), o: 101.5, h: 103, l: 101, c: 102, v: 500 });
    expect(first.asked).toHaveLength(10);
    await flushAll();
    const again = exchange();
    await new BistBulletin(dir, again.fetchFn, () => day(16) + 18 * 3600_000).bars('ZPX30');
    expect(again.asked).toEqual(['2020-03-16']);
  });

  it('asks again for a recent day without a bulletin, which may not be out yet, and for a day that failed', async () => {
    const dir = dataDir();
    const now = () => day(5) + 12 * 3600_000;
    await new BistBulletin(dir, exchange([day(4), day(5)]).fetchFn, now).bars('ZPX30');
    await flushAll();
    await expect(new BistBulletin(dir, exchange([], true).fetchFn, now).bars('ZPX30')).resolves.toHaveLength(2);
    await flushAll();
    const later = exchange();
    const bars = await new BistBulletin(dir, later.fetchFn, now).bars('ZPX30');
    expect(later.asked).toEqual(['2020-03-04', '2020-03-05']);
    expect(bars).toHaveLength(4);
  });

  it('fills a lost file back in from the bulletins', async () => {
    const before = await new BistBulletin(dataDir(), exchange().fetchFn, () => day(6)).bars('ZPX30');
    const after = await new BistBulletin(dataDir(), exchange().fetchFn, () => day(6)).bars('ZPX30');
    expect(after).toEqual(before);
    await expect(new BistBulletin(dataDir(), exchange([], true).fetchFn, () => day(6)).bars('ZPX30')).rejects.toThrow('No Borsa Istanbul data yet');
    await expect(new BistBulletin(dataDir(), exchange().fetchFn, () => day(6)).bars('XU030')).rejects.toThrow('Unknown series');
  });

  it('finds the columns by name in an older layout, and reads a day the fund did not trade as no bar', () => {
    const csv = OLD_HEADER + '2019-01-02;ZPX30.F;ZIRAAT;18.7;18.5;19;18.4;18.85;1200\r\n';
    expect(parseBulletin(csv, 'ZPX30.F')).toEqual({ t: Date.UTC(2019, 0, 2), o: 18.5, h: 19, l: 18.4, c: 18.85, v: 1200 });
    expect(parseBulletin(OLD_HEADER + '2019-01-02;ZPX30.F;ZIRAAT;0;0;0;0;0;0\r\n', 'ZPX30.F')).toBeNull();
    expect(parseBulletin(OLD_HEADER, 'ZPX30.F')).toBeNull();
    expect(() => parseBulletin('nothing', 'ZPX30.F')).toThrow('Unknown bulletin layout');
  });
});
