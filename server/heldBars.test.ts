import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { WireBar } from '../shared/stocks.ts';
import { HeldBars } from './heldBars.ts';

const DAY = 86_400_000;
const bar = (t: number, c: number): WireBar => ({ t, o: c, h: c, l: c, c, v: 1 });

function source() {
  const asked: [number, number][] = [];
  const state = { scale: 1, revised: new Map<number, number>(), fails: false };
  const fetch = async (start: number, end: number) => {
    asked.push([start / DAY, end / DAY]);
    if (state.fails) {
      throw new Error('down');
    }
    const out: WireBar[] = [];
    for (let d = Math.ceil(start / DAY); d * DAY <= end; d++) {
      out.push(bar(d * DAY, (state.revised.get(d) ?? 100 + d) * state.scale));
    }
    return out;
  };
  return { asked, state, fetch };
}

const days = (bars: WireBar[]) => [bars[0].t / DAY, bars.at(-1)!.t / DAY, bars.length];

it('asks again only for the days that can still change, and for older ones it lacks', async () => {
  const { asked, fetch } = source();
  const held = new HeldBars(5);
  expect(days(await held.range('a', 100 * DAY, 200 * DAY, 20 * DAY, fetch))).toEqual([100, 200, 101]);
  expect(asked).toHaveLength(5);
  asked.length = 0;
  expect(days(await held.range('a', 101 * DAY, 201 * DAY, 20 * DAY, fetch))).toEqual([101, 201, 101]);
  expect(asked).toEqual([[193, 201]]);
  asked.length = 0;
  expect(days(await held.range('a', 70 * DAY, 201 * DAY, 20 * DAY, fetch))).toEqual([70, 201, 132]);
  expect(asked).toEqual([[70, 80], [80, 100], [194, 201]]);
});

it('loads everything again once a split has rescaled the past', async () => {
  const { asked, state, fetch } = source();
  const held = new HeldBars(5);
  await held.range('a', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  state.scale = 0.25;
  const bars = await held.range('a', 100 * DAY, 201 * DAY, 20 * DAY, fetch);
  expect(bars.every((b) => b.c === (100 + b.t / DAY) * 0.25)).toBe(true);
  asked.length = 0;
  await held.range('a', 100 * DAY, 201 * DAY, 20 * DAY, fetch);
  expect(asked).toHaveLength(1);
});

it('takes a correction to a recent bar', async () => {
  const { state, fetch } = source();
  const held = new HeldBars(5);
  await held.range('a', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  state.revised.set(199, 1);
  const bars = await held.range('a', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  expect(bars.find((b) => b.t === 199 * DAY)!.c).toBe(1);
});

it('keeps what it has when the source fails, and holds only the series used last', async () => {
  const { asked, state, fetch } = source();
  const held = new HeldBars(2);
  await held.range('a', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  state.fails = true;
  await expect(held.range('a', 100 * DAY, 201 * DAY, 20 * DAY, fetch)).rejects.toThrow('down');
  state.fails = false;
  asked.length = 0;
  await held.range('a', 100 * DAY, 201 * DAY, 20 * DAY, fetch);
  expect(asked).toHaveLength(1);
  await held.range('b', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  await held.range('c', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  asked.length = 0;
  await held.range('a', 100 * DAY, 201 * DAY, 20 * DAY, fetch);
  expect(asked).toHaveLength(6);
});

it('remembers bars across a restart, and starts over from a damaged copy', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'tickr-bars-')), 'bars');
  const { asked, fetch } = source();
  const first = await new HeldBars(5, dir).range('AAPL|30Min|sip', 100 * DAY, 200 * DAY, 20 * DAY, fetch);
  await vi.waitFor(async () => expect((await readdir(dir)).filter((f) => f.endsWith('.json'))).toHaveLength(1));
  asked.length = 0;
  expect(await new HeldBars(5, dir).range('AAPL|30Min|sip', 100 * DAY, 200 * DAY, 20 * DAY, fetch)).toEqual(first);
  expect(asked).toEqual([[193, 200]]);
  await writeFile(join(dir, (await readdir(dir))[0]), '{"from":1,"to":2,"bars":[{}]}');
  asked.length = 0;
  expect(await new HeldBars(5, dir).range('AAPL|30Min|sip', 100 * DAY, 200 * DAY, 20 * DAY, fetch)).toEqual(first);
  expect(asked).toHaveLength(5);
});
