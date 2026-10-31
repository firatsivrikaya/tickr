import { FakeElement } from './fakeBrowser';
import type { Candle } from '../data/types';
import { Chart } from './Chart';

export { flushFrames } from './fakeBrowser';

// Private state is what these tests observe, as a canvas has nothing else to read.
export type OpenChart = Record<string, any>;

export function chartOn(callbacks = {}) {
  const container = new FakeElement();
  return new Chart(container as unknown as HTMLElement, callbacks) as unknown as OpenChart;
}

const DAY = 86_400_000;
export const context = (intervalMs = 3_600_000) => ({ intervalMs, sessionOf: (t: number) => Math.floor(t / DAY) }) as never;

export function bars(n: number, base = 100, start = Date.UTC(2026, 0, 5), ms = 3_600_000): Candle[] {
  let seed = 1;
  let price = base;
  return Array.from({ length: n }, (_, i) => {
    seed = (seed * 16807) % 2147483647;
    const open = price;
    price += (seed / 2147483647 - 0.5) * base * 0.01;
    return { time: start + i * ms, open, high: Math.max(open, price) + base * 0.002, low: Math.min(open, price) - base * 0.002, close: price, volume: 100 };
  });
}
