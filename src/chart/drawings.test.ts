import { describe, expect, it } from 'vitest';
import { channelOffsetAt, hitDrawing, moveDrawing, offsetDrawing, type DrawingView, type TextNote, type TwoPoint } from './drawings';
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
  span: () => '',
  outcome: () => null,
};

const channel: TwoPoint = { id: 'c', kind: 'channel', t1: 0, p1: 100, t2: 200, p2: 200, offset: 50 };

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
  it('returns an unlocked copy with a new id, shifted in time and price', () => {
    const line: TwoPoint = { id: 'a', kind: 'arrow', t1: 0, p1: 1, t2: 10, p2: 2, locked: true, style: { color: '#ff0000' } };
    const copy = offsetDrawing(line, (t) => t + 5, -1);
    expect(copy).toMatchObject({ kind: 'arrow', t1: 5, p1: 0, t2: 15, p2: 1, style: { color: '#ff0000' } });
    expect(copy.id).not.toBe('a');
    expect(copy.locked).toBeUndefined();
    expect(line.t1).toBe(0);
  });
});
