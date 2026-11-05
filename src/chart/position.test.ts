import { describe, expect, it } from 'vitest';
import {
  clampPosition,
  flipPosition,
  moveDrawing,
  positionOutcome,
  positionStats,
  type DrawingView,
  type Position,
} from './drawings';
import { bellAnchor, handlesOf, hitDrawing } from './drawingRender';
import { darkTheme } from './theme';

const ctx = { font: '', measureText: (t: string) => ({ width: t.length * 7 }) } as unknown as CanvasRenderingContext2D;
const view: DrawingView = {
  ctx,
  theme: darkTheme,
  width: 1000,
  top: 0,
  bottom: 500,
  x: (t) => t,
  y: (p) => 500 - p,
  price: (p) => p.toFixed(2),
  ticks: (change) => String(Math.round(change * 100)),
  span: () => '',
  outcome: () => null,
  vwap: () => null,
  profile: () => null,
  regression: () => null,
  lastTime: null,
  barSpacing: 6,
  repaint: () => {},
};

const long: Position = { id: 'p', kind: 'long', start: 100, end: 300, entry: 200, stop: 190, target: 230 };

describe('position stats', () => {
  it('measures reward, risk and their ratio', () => {
    // Reward 30 and risk 10 on a 200 entry: 15% and 5%, 3:1.
    expect(positionStats(long)).toEqual({ reward: 30, risk: 10, rewardPct: 15, riskPct: 5, ratio: 3, riskAmount: null, qty: null });
  });

  it('sizes the position from account size and risk %', () => {
    // 1% of 10,000 is 100 at risk; 10 risk per unit gives 10 units.
    const s = positionStats({ ...long, account: 10_000, risk: 1 });
    expect([s.riskAmount, s.qty]).toEqual([100, 10]);
  });

  it('has no ratio while the stop sits on the entry', () => {
    expect(positionStats({ ...long, stop: 200 }).ratio).toBeNaN();
  });
});

describe('position outcome', () => {
  const bar = (time: number, low: number, high: number) => ({ time, low, high });

  it('reports the first of target and stop to be touched', () => {
    const bars = [bar(90, 150, 260), bar(100, 195, 205), bar(110, 198, 231), bar(120, 185, 240)];
    // Bar 0 is before the start; bar 2 reaches the target (high 231 ≥ 230) before bar 3 reaches the stop.
    expect(positionOutcome(bars, 1, long)).toEqual({ hit: 'target', index: 2 });
  });

  it('counts a bar that spans both as the stop', () => {
    expect(positionOutcome([bar(100, 180, 240)], 0, long)).toEqual({ hit: 'stop', index: 0 });
  });

  it('mirrors for shorts and ignores bars after the end', () => {
    const short = flipPosition(long);
    expect([short.stop, short.target]).toEqual([210, 170]);
    expect(positionOutcome([bar(100, 195, 209), bar(150, 169, 205)], 0, short)).toEqual({ hit: 'target', index: 1 });
    expect(positionOutcome([bar(400, 100, 300)], 0, short)).toBeNull();
  });
});

describe('position geometry', () => {
  it('exposes entry, target, stop and width handles and hits its body', () => {
    expect(handlesOf(view, long)).toEqual([
      ['p1', 100, 300],
      ['p2', 100, 270],
      ['p3', 100, 310],
      ['p4', 300, 300],
    ]);
    expect(hitDrawing(view, long, 200, 290)).toBe('body');
    expect(hitDrawing(view, long, 200, 250)).toBeNull();
  });

  it('keeps target and stop on their side of the entry when dragged', () => {
    const d = { ...long };
    moveDrawing(d, long, 'p2', 0, 150, (t) => t, 0);
    expect(d.target).toBe(200);
    const s: Position = { ...long, kind: 'short', stop: 190 };
    clampPosition(s);
    expect(s.stop).toBe(200);
  });

  it('moves everything with the body', () => {
    const d = { ...long };
    moveDrawing(d, long, 'body', 0, 0, (t) => t + 10, 5);
    expect([d.start, d.end, d.entry, d.stop, d.target]).toEqual([110, 310, 205, 195, 235]);
  });

  it('places the alert bell just past the end of a line', () => {
    expect(bellAnchor(view, { id: 't', kind: 'trend', t1: 0, p1: 100, t2: 400, p2: 200 })).toEqual([412, 288]);
  });
});
