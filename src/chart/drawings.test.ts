import { describe, expect, it } from 'vitest';
import {
  drawingPrices,
  FIB_EXTENSIONS,
  fibExtPrice,
  fibOf,
  fibPrice,
  moveDrawing,
  offsetDrawing,
  setDrawingPrices,
  typedPrices,
  type Drawing,
  type DrawingView,
  type FibStyle,
  type Shape,
  type TextNote,
  type ThreePoint,
  type TwoPoint,
} from './drawings';
import { channelOffsetAt, hitDrawing, renderDrawing } from './drawingRender';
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

const channel: TwoPoint = { id: 'c', kind: 'channel', t1: 0, p1: 100, t2: 200, p2: 200, offset: 50 };

describe('a line’s ends and stats', () => {
  const line = (kind: 'trend' | 'ray' | 'extended' | 'arrow', style?: TwoPoint['style']): TwoPoint => ({ id: 'l', kind, t1: 300, p1: 100, t2: 500, p2: 200, style });
  const reaches = (d: TwoPoint) => [hitDrawing(view, d, 200, 450), hitDrawing(view, d, 600, 250)].map((hit) => hit === 'body');

  function drawn(d: TwoPoint) {
    const texts: string[] = [];
    let heads = 0;
    const pen = new Proxy({ font: '' } as Record<string, unknown>, {
      get: (t, k: string) =>
        k in t ? t[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 7 }) : k === 'fillText' ? (s: string) => texts.push(s) : k === 'closePath' ? () => heads++ : () => {},
    });
    renderDrawing({ ...view, ctx: pen as unknown as CanvasRenderingContext2D, span: () => '20 bars, 1d' }, d, 'normal');
    return { texts, heads };
  }

  it('run on where they are extended, as the ray and the extended line always did', () => {
    expect(['trend', 'ray', 'extended', 'arrow'].map((k) => reaches(line(k as 'trend')))).toEqual([[false, false], [false, true], [true, true], [false, false]]);
    expect(reaches(line('trend', { ends: ['extend', 'plain'] }))).toEqual([true, false]);
    expect(reaches(line('ray', { ends: ['plain', 'plain'] }))).toEqual([false, false]);
  });

  it('carry an arrow on either end or both', () => {
    expect(drawn(line('trend')).heads).toBe(0);
    expect(drawn(line('arrow')).heads).toBe(1);
    expect(drawn(line('trend', { ends: ['arrow', 'arrow'] })).heads).toBe(2);
  });

  it('keep the stats off the line, whichever way it runs', () => {
    const boxes: number[][] = [];
    const pen = new Proxy({ font: '' } as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 7 }) : k === 'roundRect' ? (...box: number[]) => boxes.push(box) : () => {}),
    });
    for (const [t1, p1, t2, p2] of [[300, 100, 500, 200], [300, 200, 500, 100], [500, 200, 300, 100], [500, 100, 300, 200]]) {
      const d: TwoPoint = { id: 'l', kind: 'extended', t1, p1, t2, p2, style: { stats: ['percent', 'angle'] } };
      renderDrawing({ ...view, ctx: pen as unknown as CanvasRenderingContext2D }, d, 'normal');
      const [left, top, w, h] = boxes.pop()!;
      const inside = Array.from({ length: 101 }, (_, i) => left + (w * i) / 100).filter((x) => {
        const y = 500 - (p1 + ((x - t1) / (t2 - t1)) * (p2 - p1));
        return y >= top && y <= top + h;
      });
      expect(inside).toEqual([]);
    }
  });

  it('show only the stats picked', () => {
    expect(drawn(line('trend')).texts).toEqual([]);
    expect(drawn(line('trend', { stats: ['price', 'percent', 'bars', 'angle'] })).texts).toEqual(['+100.00 (+100.00%)', '20 bars, 1d', '26.6°']);
    expect(drawn(line('trend', { stats: ['angle', 'percent'] })).texts).toEqual(['+100.00%', '26.6°']);
  });
});

describe('parallel channel', () => {
  it('measures the offset from the base line at the cursor', () => {
    expect(channelOffsetAt(view, channel, 100, 190)).toBeCloseTo(40);
  });

  it('hits inside the band and on the width handle', () => {
    expect(hitDrawing(view, channel, 100, 500 - 175)).toBe('body');
    expect(hitDrawing(view, channel, 100, 500 - 260)).toBeNull();
    expect(hitDrawing(view, channel, 100, 500 - 200)).toBe('p3');
  });

  it('drags the width handle without moving the base line', () => {
    const d = structuredClone(channel);
    moveDrawing(d, channel, 'p3', 120, 230, (t) => t, 0);
    expect(d.offset).toBeCloseTo(80);
    expect([d.p1, d.p2]).toEqual([100, 200]);
  });
});

describe('text notes', () => {
  const note: TextNote = { id: 't', kind: 'text', t: 100, p: 250, text: 'hello' };

  it('hits within the text box only', () => {
    expect(hitDrawing(view, note, 120, 250)).toBe('body');
    expect(hitDrawing(view, note, 300, 250)).toBeNull();
  });

  it('moves with the body', () => {
    const d = structuredClone(note);
    moveDrawing(d, note, 'body', 0, 0, (t) => t + 10, 5);
    expect([d.t, d.p]).toEqual([110, 255]);
  });
});

describe('offsetDrawing', () => {
  it('returns an unlocked, visible copy with a new id, shifted in time and price', () => {
    const line: TwoPoint = { id: 'a', kind: 'arrow', t1: 0, p1: 1, t2: 10, p2: 2, locked: true, hidden: true, style: { color: '#ff0000' } };
    const copy = offsetDrawing(line, (t) => t + 5, -1);
    expect(copy).toMatchObject({ kind: 'arrow', t1: 5, p1: 0, t2: 15, p2: 1, style: { color: '#ff0000' } });
    expect(copy.id).not.toBe('a');
    expect(copy.locked).toBeUndefined();
    expect(copy.hidden).toBeUndefined();
    expect(line.t1).toBe(0);
  });
});

describe('three-point tools', () => {
  const fork: ThreePoint = { id: 'f', kind: 'pitchfork', t1: 0, p1: 100, t2: 100, p2: 200, t3: 100, p3: 0 };

  it('pitchfork tines run parallel to the median from the outer points', () => {
    expect(hitDrawing(view, fork, 300, 400)).toBe('body');
    expect(hitDrawing(view, fork, 300, 300)).toBe('body');
    expect(hitDrawing(view, fork, 300, 500)).toBe('body');
    expect(hitDrawing(view, fork, 300, 350)).toBeNull();
    expect(hitDrawing(view, fork, 100, 300)).toBe('p2');
  });

  it('a fib extension projects the first leg from the third point', () => {
    const ext: ThreePoint = { id: 'e', kind: 'fibext', t1: 0, p1: 100, t2: 50, p2: 150, t3: 80, p3: 120 };
    const expected = [120, 150.9, 170, 200.9, 250.9, 300.9, 331.8];
    FIB_EXTENSIONS.forEach((l, i) => expect(fibExtPrice(ext, l)).toBeCloseTo(expected[i]));
    expect(hitDrawing(view, ext, 100, 500 - 170)).toBe('body');
    expect(hitDrawing(view, ext, 200, 500 - 170)).toBeNull();
  });

  it('move as a whole or by any point', () => {
    const tri: ThreePoint = { id: 't', kind: 'triangle', t1: 0, p1: 0, t2: 100, p2: 0, t3: 50, p3: 100 };
    const moved = structuredClone(tri);
    moveDrawing(moved, tri, 'p3', 60, 90, (t) => t, 0);
    expect([moved.t3, moved.p3, moved.t1]).toEqual([60, 90, 0]);
    moveDrawing(moved, tri, 'body', 0, 0, (t) => t + 10, 5);
    expect([moved.t1, moved.p1, moved.t3, moved.p3]).toEqual([10, 5, 60, 105]);
    expect(hitDrawing(view, tri, 50, 470)).toBe('body');
  });
});

describe('single-point and freehand tools', () => {
  it('a horizontal ray only reaches right of its start', () => {
    const ray: Drawing = { id: 'h', kind: 'hray', time: 200, price: 100 };
    expect(hitDrawing(view, ray, 600, 400)).toBe('body');
    expect(hitDrawing(view, ray, 100, 400)).toBeNull();
    expect(hitDrawing(view, ray, 200, 400)).toBe('p1');
  });

  it('a brush is hit along its stroke and moves every point', () => {
    const brush: Drawing = { id: 'b', kind: 'brush', points: [0, 100, 50, 150, 100, 100] };
    expect(hitDrawing(view, brush, 25, 375)).toBe('body');
    expect(hitDrawing(view, brush, 50, 300)).toBeNull();
    const moved = structuredClone(brush);
    moveDrawing(moved, brush, 'body', 0, 0, (t) => t + 5, -10);
    expect(moved.kind === 'brush' && moved.points).toEqual([5, 90, 55, 140, 105, 90]);
  });

  it('an ellipse is hit inside its outline', () => {
    const ellipse: TwoPoint = { id: 'e', kind: 'ellipse', t1: 0, p1: 0, t2: 200, p2: 100 };
    expect(hitDrawing(view, ellipse, 100, 450)).toBe('body');
    expect(hitDrawing(view, ellipse, 10, 410)).toBeNull();
  });
});

describe('point-list shapes', () => {
  it('move as a whole or by any of their points', () => {
    const shape: Shape = { id: 's', kind: 'flattop', points: [0, 100, 200, 200, 100, 300] };
    const moved = structuredClone(shape);
    moveDrawing(moved, shape, 'p3', 120, 280, (t) => t, 0);
    expect(moved.points).toEqual([0, 100, 200, 200, 120, 280]);
    moveDrawing(moved, shape, 'body', 0, 0, (t) => t + 10, -5);
    expect(moved.points).toEqual([10, 95, 210, 195, 110, 295]);
  });

  it('are hit on their lines, inside their fills and on their points', () => {
    const flat: Shape = { id: 'f', kind: 'flattop', points: [0, 100, 200, 200, 100, 300] };
    expect(hitDrawing(view, flat, 200, 300)).toBe('p2');
    expect(hitDrawing(view, flat, 100, 250)).toBe('body');
    expect(hitDrawing(view, flat, 300, 250)).toBeNull();
    const cross: Shape = { id: 'c', kind: 'crossline', points: [300, 100] };
    expect(hitDrawing(view, cross, 900, 400)).toBe('body');
    expect(hitDrawing(view, cross, 300, 20)).toBe('body');
    expect(hitDrawing(view, cross, 600, 200)).toBeNull();
  });

  it('a fixed Gann square stays square on screen, sized by the points’ horizontal distance', () => {
    const square: Shape = { id: 'g', kind: 'gannfixed', points: [100, 100, 200, 300] };
    expect(hitDrawing(view, square, 150, 350)).toBe('body');
    expect(hitDrawing(view, square, 150, 250)).toBeNull();
  });

  it('a bars pattern is hit over the prices of the bars it copied', () => {
    const pattern: Shape = { id: 'b', kind: 'barspattern', points: [0, 100, 30, 100], bars: [0, 20, -10, 5, 5, 8, -2, 1] };
    expect(hitDrawing(view, pattern, 15, 390)).toBe('body');
    expect(hitDrawing(view, pattern, 15, 350)).toBeNull();
  });
});

describe('tables', () => {
  it('are hit over their cells, which the lines and `|` split', () => {
    const table: TextNote = { id: 't', kind: 'table', t: 100, p: 400, text: 'a | b\nc | d' };
    expect(hitDrawing(view, table, 130, 140)).toBe('body');
    expect(hitDrawing(view, table, 200, 120)).toBeNull();
  });
});

describe('callouts', () => {
  const callout: Drawing = { id: 'k', kind: 'callout', t: 0, p: 100, bt: 200, bp: 300, text: 'hi' };

  it('grabs the tip, the bubble or the pointer', () => {
    expect(hitDrawing(view, callout, 1, 401)).toBe('p1');
    expect(hitDrawing(view, callout, 210, 200)).toBe('p2');
    expect(hitDrawing(view, callout, 107.5, 300)).toBe('body');
    expect(hitDrawing(view, callout, 100, 450)).toBeNull();
  });

  it('dragging the bubble leaves the tip where it points, dragging the pointer moves both', () => {
    const bubble = structuredClone(callout);
    moveDrawing(bubble, callout, 'p2', 0, 0, (t) => t + 5, -10);
    expect(bubble).toMatchObject({ t: 0, p: 100, bt: 205, bp: 290 });
    const both = structuredClone(callout);
    moveDrawing(both, callout, 'body', 0, 0, (t) => t + 5, -10);
    expect(both).toMatchObject({ t: 5, p: 90, bt: 205, bp: 290 });
    const tip = structuredClone(callout);
    moveDrawing(tip, callout, 'p1', 50, 120, (t) => t, 0);
    expect(tip).toMatchObject({ t: 50, p: 120, bt: 200, bp: 300 });
  });
});

describe('fixed range volume profile', () => {
  const profiled: DrawingView = {
    ...view,
    profile: () => ({ low: 50, step: 25, up: [1, 2, 3, 4], down: [0, 1, 0, 1], poc: 3, valueLow: 1, valueHigh: 3 }),
  };
  const d: TwoPoint = { id: 'v', kind: 'vprofile', t1: 300, p1: 400, t2: 100, p2: 420 };

  it('is selected anywhere over its bars’ prices, not where it was dragged', () => {
    expect(hitDrawing(profiled, d, 200, 400)).toBe('body');
    expect(hitDrawing(profiled, d, 200, 90)).toBeNull();
    expect(hitDrawing(profiled, d, 350, 400)).toBeNull();
    expect(hitDrawing(view, d, 200, 400)).toBeNull();
  });

  it('puts its handles at the middle of the profile', () => {
    expect(hitDrawing(profiled, d, 100, 400)).toBe('p2');
    expect(hitDrawing(profiled, d, 300, 400)).toBe('p1');
  });
});

describe('drawing prices', () => {
  it('lists each point’s price and sets the ones typed, leaving blanks alone', () => {
    const trend: Drawing = { id: 't', kind: 'trend', t1: 1, p1: 10, t2: 2, p2: 20 };
    expect(drawingPrices(trend)).toEqual([
      { label: '#1 price', price: 10 },
      { label: '#2 price', price: 20 },
    ]);
    setDrawingPrices(trend, [NaN, 25.5]);
    expect(trend).toMatchObject({ t1: 1, p1: 10, t2: 2, p2: 25.5 });
    const ray: Drawing = { id: 'r', kind: 'hray', time: 1, price: 5 };
    setDrawingPrices(ray, [7]);
    expect(ray).toMatchObject({ time: 1, price: 7 });
    expect(drawingPrices({ id: 'v', kind: 'vline', time: 1 })).toEqual([]);
  });

  it('takes only the prices that were retyped, so a rounded one shown in a field doesn’t move its point', () => {
    expect(typedPrices(['45198.08', '46562.54', '1.00'], ['45198.08', '46,600.5', ' '])).toEqual([NaN, 46600.5, NaN]);
  });

  it('keeps a position’s target and stop on the right side of its entry', () => {
    const long: Drawing = { id: 'l', kind: 'long', start: 1, end: 2, entry: 100, stop: 90, target: 120 };
    setDrawingPrices(long, [100, 95, 90]);
    expect(long).toMatchObject({ entry: 100, target: 100, stop: 90 });
  });
});

describe('fib retracement settings', () => {
  const fib = (style?: FibStyle): TwoPoint => ({ id: 'f', kind: 'fib', t1: 0, p1: 200, t2: 1, p2: 100, style: style && { fib: style } });

  it('shows the seven classic levels until told otherwise, with 24 slots to edit', () => {
    expect(fibOf(fib()).shown.map((l) => l.value)).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    expect(fibOf(fib()).levels).toHaveLength(24);
    expect(fibPrice(fib(), 0.618)).toBeCloseTo(161.8);
  });

  it('shows the levels that are switched on, lowest first', () => {
    const levels = [
      { value: 1.618, color: '#112233', on: true },
      { value: 0.5, color: '#445566', on: false },
      { value: 0.886, color: '#778899', on: true },
    ];
    expect(fibOf(fib({ levels })).shown.map((l) => l.value)).toEqual([0.886, 1.618]);
  });

  it('measures from the other end when reversed, and by ratio on a log scale', () => {
    expect(fibPrice(fib({ reverse: true }), 0.25)).toBeCloseTo(175);
    expect(fibPrice(fib({ log: true }), 0.5)).toBeCloseTo(Math.sqrt(200 * 100));
    expect(fibPrice({ ...fib({ log: true }), p2: 0 }, 0.5)).toBe(100);
  });

  it('falls back to the defaults for stored settings it can’t read', () => {
    const broken = { levels: [{ value: 'x', color: 'red', on: true }, null], fill: 'a lot', size: 999, align: 'up', oneColor: 'blue' } as unknown as FibStyle;
    const read = fibOf(fib(broken));
    expect(read.shown).toEqual([]);
    expect([read.fill, read.size, read.align, read.oneColor]).toEqual([0.08, 11, 'left', undefined]);
  });
});
