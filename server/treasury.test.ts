import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TENORS } from '../shared/yields.ts';
import { flushAll } from './jsonFile.ts';
import { parseCurves, TreasuryCurves } from './treasury.ts';

const HOUR = 3_600_000;
const FILES: Record<number, string> = {
  2025: 'Date,"1 Mo","1.5 Month","2 Yr","10 Yr"\n12/31/2025,3.74,3.72,3.47,4.18\n12/30/2025,3.70,,3.45,4.12\n',
  2026: 'Date,"1 Mo","1.5 Month","2 Yr","10 Yr"\n12/14/2026,4.29,4.34,4.72,4.86\n12/11/2026,4.29,4.32,4.74,4.88\n',
};

function curves(dir = mkdtempSync(join(tmpdir(), 'treasury-')), files = { ...FILES }) {
  const asked: number[] = [];
  const clock = { now: Date.parse('2026-12-15T17:00:00Z'), down: false };
  const fetchFn = async (url: string | URL | Request) => {
    const year = Number(/csv\/(\d{4})\//.exec(String(url))![1]);
    asked.push(year);
    if (clock.down) {
      return new Response('', { status: 503 });
    }
    return files[year] ? new Response(files[year]) : new Response('<html>', { status: 404 });
  };
  return { asked, clock, files, dir, source: new TreasuryCurves(dir, fetchFn as typeof fetch, () => clock.now) };
}

const at = (yields: (number | null)[], tenor: (typeof TENORS)[number]) => yields[TENORS.indexOf(tenor)];

describe('parseCurves', () => {
  it('reads each year’s own columns, oldest first, with gaps left empty', () => {
    const days = parseCurves(FILES[2025]);
    expect(days.map(([d]) => d)).toEqual(['2025-12-30', '2025-12-31']);
    expect([at(days[0][1], '1M'), at(days[0][1], '1.5M'), at(days[0][1], '10Y'), at(days[0][1], '30Y')]).toEqual([3.7, null, 4.12, null]);
  });
});

describe('TreasuryCurves', () => {
  it('gives the latest curve on or before a day, across New Year too', async () => {
    const { source } = curves();
    expect((await source.on('2026-12-13'))?.day).toBe('2026-12-11');
    expect(await source.on('2026-01-01')).toMatchObject({ on: '2026-01-01', day: '2025-12-31' });
    expect((await source.on('2026-12-15'))?.day).toBe('2026-12-14');
  });

  it('reads a past year once, and keeps it across restarts', async () => {
    const first = curves();
    await first.source.on('2025-12-31');
    await flushAll();
    const second = curves(first.dir);
    second.clock.down = true;
    expect((await second.source.on('2025-12-31'))?.day).toBe('2025-12-31');
    expect(second.asked).toEqual([]);
  });

  it('shows the copy while it reads the year again, and the new curve after', async () => {
    const { source, clock, files, asked } = curves();
    await source.on('2026-12-15');
    files[2026] = files[2026].replace('\n', '\n12/15/2026,4.28,4.33,4.70,4.85\n');
    clock.now += 2 * HOUR;
    expect((await source.on('2026-12-15'))?.day).toBe('2026-12-14');
    expect(asked).toEqual([2026, 2026]);
    await new Promise((r) => setTimeout(r));
    expect((await source.on('2026-12-15'))?.day).toBe('2026-12-15');
  });

  it('waits for the file once its copy is a day old, and falls back on the copy when Treasury is down', async () => {
    const { source, clock, files } = curves();
    await source.on('2026-12-15');
    files[2026] = files[2026].replace('\n', '\n12/16/2026,4.28,4.33,4.70,4.85\n');
    clock.now += 30 * HOUR;
    expect((await source.on('2026-12-16'))?.day).toBe('2026-12-16');
    clock.now += 30 * HOUR;
    clock.down = true;
    expect((await source.on('2026-12-17'))?.day).toBe('2026-12-16');
  });

  it('shows the old year’s last curve until the new year has a file', async () => {
    const { source, clock } = curves();
    clock.now = Date.parse('2027-01-01T12:00:00Z');
    expect((await source.on('2027-01-01'))?.day).toBe('2026-12-14');
  });

  it('fails when Treasury is down and nothing is kept, then tries again', async () => {
    const { source, clock } = curves();
    clock.down = true;
    await expect(source.on('2026-12-15')).rejects.toThrow('US Treasury: 503');
    clock.down = false;
    expect((await source.on('2026-12-15'))?.day).toBe('2026-12-14');
  });
});
