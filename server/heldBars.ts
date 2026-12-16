import type { WireBar } from '../shared/stocks.ts';

const DAY = 86_400_000;
// Late and corrected trades can still change a bar for a day or so after it.
const SETTLES_AFTER = 2 * DAY;
// Long enough to hold a trading day whatever the weekend and holidays, so the two stretches can be compared.
const OVERLAP = 5 * DAY;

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

// A split, or a dividend where prices are adjusted for those, rescales every bar before it, which a bar in both shows.
function sameScale(held: WireBar[], fresh: WireBar[]) {
  const closes = new Map(fresh.map((b) => [b.t, b.c]));
  const shared = held.filter((b) => closes.has(b.t));
  return !held.length || (shared.length > 0 && shared.every((b) => Math.abs(b.c / closes.get(b.t)! - 1) < 1e-5));
}

// Bars already fetched and old enough not to change, so a chart opened again costs its last few days rather than months.
export class HeldBars {
  private readonly held = new Map<string, Held>();
  private readonly size: number;

  constructor(size: number) {
    this.size = size;
  }

  async range(key: string, start: number, end: number, span: number, fetch: FetchBars): Promise<WireBar[]> {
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
    this.keep(key, start, end, bars);
    return bars;
  }

  private keep(key: string, from: number, end: number, bars: WireBar[]) {
    const to = end - SETTLES_AFTER;
    this.held.delete(key);
    this.held.set(key, { from, to, bars: bars.filter((b) => b.t < to) });
    while (this.held.size > this.size) {
      this.held.delete(this.held.keys().next().value!);
    }
  }
}
