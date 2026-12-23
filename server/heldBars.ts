import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WireBar } from '../shared/stocks.ts';

const DAY = 86_400_000;
// Late and corrected trades can still change a bar for a day or so after it.
const SETTLES_AFTER = 2 * DAY;
const OVERLAP = 5 * DAY;
// Bars this old never change, so a copy a day behind costs the next start nothing.
const SAVE_EVERY = DAY;
const MAX_FILES = 600;

interface Held {
  from: number;
  to: number;
  bars: WireBar[];
}

export type FetchBars = (start: number, end: number) => Promise<WireBar[]>;

const joined = (parts: WireBar[][]) => {
  const out: WireBar[] = [];
  for (const bar of parts.flat()) {
    if (!out.length || bar.t > out[out.length - 1].t) {
      out.push(bar);
    }
  }
  return out;
};

// Side by side, as Alpaca ends a page after a stretch of time however few bars it holds.
export async function inWindows(start: number, end: number, span: number, fetch: FetchBars) {
  const count = Math.max(0, Math.ceil((end - start) / span));
  const parts = Array.from({ length: count }, (_, k) => fetch(Math.max(start, end - (count - k) * span), end - (count - k - 1) * span));
  return joined(await Promise.all(parts));
}

function sameScale(held: WireBar[], fresh: WireBar[]) {
  const closes = new Map(fresh.map((b) => [b.t, b.c]));
  const shared = held.filter((b) => closes.has(b.t));
  return !held.length || (shared.length > 0 && shared.every((b) => Math.abs(b.c / closes.get(b.t)! - 1) < 1e-5));
}

function isHeld(raw: unknown): raw is Held {
  const h = raw as Held | null;
  const isBar = (b: WireBar) => !!b && [b.t, b.o, b.h, b.l, b.c, b.v].every(Number.isFinite);
  return !!h && Number.isFinite(h.from) && Number.isFinite(h.to) && Array.isArray(h.bars) && h.bars.every(isBar);
}

export class HeldBars {
  private readonly held = new Map<string, Held>();
  private readonly savedTo = new Map<string, number>();
  private readonly size: number;
  private readonly dir: string | null;
  private ready: Promise<unknown> | null = null;

  constructor(size: number, dir: string | null = null) {
    this.size = size;
    this.dir = dir;
  }

  private file(key: string) {
    return join(this.dir!, `${encodeURIComponent(key)}.json`);
  }

  private async restore(key: string) {
    if (!this.dir || this.held.has(key)) {
      return;
    }
    const raw: unknown = await readFile(this.file(key), 'utf8').then(JSON.parse).catch(() => null);
    if (isHeld(raw) && !this.held.has(key)) {
      this.held.set(key, raw);
      this.savedTo.set(key, raw.to);
    }
  }

  // Only a cache: a copy that can't be written or read is loaded from the source again.
  private async save(key: string, held: Held) {
    if (!this.dir || !held.bars.length || held.to - (this.savedTo.get(key) ?? -Infinity) < SAVE_EVERY) {
      return;
    }
    this.savedTo.set(key, held.to);
    const path = this.file(key);
    try {
      this.ready ??= mkdir(this.dir, { recursive: true }).then(() => this.prune());
      await this.ready;
      await writeFile(`${path}.partial`, JSON.stringify(held));
      await rename(`${path}.partial`, path);
    } catch {
      this.savedTo.delete(key);
    }
  }

  private async prune() {
    const names = await readdir(this.dir!);
    if (names.length <= MAX_FILES) {
      return;
    }
    const files = await Promise.all(names.map(async (name) => ({ name, at: (await stat(join(this.dir!, name))).mtimeMs })));
    const old = files.sort((a, b) => b.at - a.at).slice(MAX_FILES);
    await Promise.all(old.map(({ name }) => rm(join(this.dir!, name), { force: true })));
  }

  async range(key: string, start: number, end: number, span: number, fetch: FetchBars): Promise<WireBar[]> {
    await this.restore(key);
    const held = this.held.get(key);
    if (held && held.to > start && held.to <= end) {
      const [older, newer] = await Promise.all([inWindows(start, held.from, span, fetch), inWindows(held.to - OVERLAP, end, span, fetch)]);
      if (sameScale(held.bars, newer)) {
        const bars = joined([older, held.bars, newer]);
        this.keep(key, Math.min(start, held.from), end, bars);
        return bars.filter((b) => b.t >= start);
      }
    }
    const bars = await inWindows(start, end, span, fetch);
    this.savedTo.delete(key);
    this.keep(key, start, end, bars);
    return bars;
  }

  private keep(key: string, from: number, end: number, bars: WireBar[]) {
    const to = end - SETTLES_AFTER;
    this.held.delete(key);
    const held = { from, to, bars: bars.filter((b) => b.t < to) };
    this.held.set(key, held);
    void this.save(key, held);
    while (this.held.size > this.size) {
      this.held.delete(this.held.keys().next().value!);
    }
  }
}
