import { describe, expect, it } from 'vitest';
import type { Drawing, DrawingStyle, DrawingView } from './drawings';
import { hitDrawing, renderDrawing } from './drawingRender';
import { darkTheme } from './theme';

interface Drawn {
  lines: string[];
  texts: string[];
}

function draw(d: Drawing): Drawn {
  const lines: string[] = [];
  const texts: string[] = [];
  let path: string[] = [];
  const state: Record<string, unknown> = { font: '', strokeStyle: '', fillStyle: '' };
  const point = (x: number, y: number) => path.push(`${x.toFixed(0)},${y.toFixed(0)}`);
  const pen = new Proxy(state, {
    get: (t, k: string) => {
      const calls: Record<string, unknown> = {
        beginPath: () => (path = []),
        moveTo: point,
        lineTo: point,
        stroke: () => lines.push(`${t.strokeStyle} ${path[0]} ${path[path.length - 1]}`),
        fillText: (s: string) => texts.push(`${t.fillStyle} ${s}`),
        measureText: (s: string) => ({ width: s.length * 7 }),
      };
      return k in t ? t[k] : (calls[k] ?? (() => {}));
    },
  });
  renderDrawing({ ...view, ctx: pen as unknown as CanvasRenderingContext2D }, d, 'normal');
  return { lines, texts };
}

const view = {
  theme: darkTheme,
  width: 1000,
  top: 0,
  bottom: 500,
  x: (t: number) => t,
  y: (p: number) => 500 - p,
  price: (p: number) => p.toFixed(2),
  span: () => '',
  barSpacing: 6,
} as unknown as DrawingView;

const SHAPES = ['fibchannel', 'fibfan', 'fibtime', 'fibtimezone', 'fibcircles', 'fibarcs', 'fibwedge', 'pitchfan'] as const;
const POINTS = { two: [300, 100, 400, 200], three: [300, 100, 400, 200, 450, 150] };
const TWO = new Set<string>(['fibfan', 'fibtimezone', 'fibcircles', 'fibarcs']);

const shape = (kind: (typeof SHAPES)[number], style?: DrawingStyle): Drawing => ({ id: 's', kind, points: TWO.has(kind) ? POINTS.two : POINTS.three, style });
const extension = (style?: DrawingStyle): Drawing => ({ id: 'e', kind: 'fibext', t1: 300, p1: 100, t2: 400, p2: 200, t3: 450, p3: 150, style });

describe('the fib tools', () => {
  it.each([...SHAPES])('draws a %s with the levels, color, text and line picked', (kind) => {
    const levels = [
      { value: 0.5, color: '#ff0000', on: true },
      { value: 0.7, color: '#00ff00', on: false },
      { value: 2, color: '#ff00ff', on: true },
    ];
    const named = draw(shape(kind, { fib: { levels, text: 'percent' } })).texts;
    expect(new Set(named)).toEqual(new Set(['#ff0000 50.00%', '#ff00ff 200.00%']));
    const one = draw(shape(kind, { fib: { levels, oneColor: '#abcdef', text: 'none' } }));
    expect(one.texts).toEqual([]);
    expect(one.lines.filter((l) => l.startsWith('#abcdef')).length).toBeGreaterThanOrEqual(2);
  });

  it('extends, reverses and hides the trend of an extension, and can be picked up on its own levels', () => {
    const on = (value: number) => ({ value, color: '#ff0000', on: true });
    const plain = extension({ fib: { levels: [on(1)], trend: false } });
    expect(draw(plain)).toEqual({ lines: ['#ff0000 450,251 550,251'], texts: ['#ff0000 1 (250.00)'] });
    expect(draw(extension({ fib: { levels: [on(1)], trend: false, left: true, right: true, reverse: true } })).lines).toEqual(['#ff0000 0,451 1000,451']);
    expect(hitDrawing(view, plain, 500, 250)).toBe('body');
    expect(hitDrawing(view, plain, 500, 188)).toBeNull();
  });

  it('starts each tool from its usual levels', () => {
    const levels = (d: Drawing) => [...new Set(draw(d).texts.map((t) => t.split(' ')[1]))].join(' ');
    expect(Object.fromEntries(SHAPES.map((kind) => [kind, levels(shape(kind))]))).toEqual({
      fibchannel: '0 0.236 0.382 0.5 0.618 0.786 1',
      fibfan: '0.25 0.382 0.5 0.618 0.75 1',
      fibtime: '0 0.382 0.5 0.618 1 1.382 1.618 2 2.382 2.618 3 3.618 4.236',
      fibtimezone: '0 1 2 3 5 8 13 21 34 55 89',
      fibcircles: '0.236 0.382 0.5 0.618 0.786 1 1.618 2.618',
      fibarcs: '0.236 0.382 0.5 0.618 0.786 1',
      fibwedge: '0.236 0.382 0.5 0.618 0.786 1',
      pitchfan: '0 0.25 0.382 0.5 0.618 0.75 1',
    });
    expect(levels(extension())).toBe('0 0.618 1 1.618 2.618 3.618 4.236');
  });
});
