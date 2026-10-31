import { describe, expect, it, vi } from 'vitest';
import { TouchGestures, type TouchHandlers } from './touch';

const handlers = () => {
  const calls: string[] = [];
  const h: TouchHandlers = {
    longPress: (x, y) => calls.push(`long ${x},${y}`),
    longPressRelease: (x, y) => calls.push(`menu ${x},${y}`),
    tap: (x, y) => calls.push(`tap ${x},${y}`),
    doubleTap: () => calls.push('double'),
    pinchStart: (cx) => calls.push(`start ${cx}`),
    pinch: (scale, cx) => calls.push(`pinch ${scale.toFixed(2)} ${cx}`),
    pinchEnd: (rest) => calls.push(`end ${rest ? `${rest.x},${rest.y}` : 'none'}`),
  };
  return { h, calls };
};

describe('TouchGestures', () => {
  it('reports pinch scale and center, then hands the remaining finger back', () => {
    const { h, calls } = handlers();
    const g = new TouchGestures(h);
    g.down(1, 100, 50);
    expect(g.down(2, 200, 50)).toBe(true);
    expect(g.move(2, 300, 50)).toBe(true);
    g.up(2, 300, 50);
    expect(calls).toEqual(['start 150', 'pinch 2.00 200', 'end 100,50']);
    expect(g.pinching).toBe(false);
  });

  it('detects a double tap but not two slow taps', () => {
    const { h, calls } = handlers();
    const g = new TouchGestures(h);
    g.down(1, 10, 10, 0);
    g.up(1, 10, 10, 50);
    g.down(1, 12, 10, 150);
    g.up(1, 12, 10, 200);
    g.down(1, 12, 10, 1000);
    g.up(1, 12, 10, 1050);
    expect(calls).toEqual(['tap 10,10', 'double', 'tap 12,10']);
  });

  it('turns a still press into a crosshair, but not a drag', () => {
    vi.useFakeTimers();
    const { h, calls } = handlers();
    const g = new TouchGestures(h);
    g.down(1, 10, 10);
    g.move(1, 40, 10);
    vi.advanceTimersByTime(600);
    g.up(1, 40, 10);
    g.down(1, 10, 10);
    vi.advanceTimersByTime(600);
    expect(calls).toEqual(['long 10,10']);
    expect(g.crosshair).toBe(true);
    vi.useRealTimers();
  });

  it('opens the menu when a long press is let go without moving, but keeps the crosshair after a drag', () => {
    vi.useFakeTimers();
    const { h, calls } = handlers();
    const g = new TouchGestures(h);
    g.down(1, 10, 10);
    vi.advanceTimersByTime(600);
    g.up(1, 10, 10);
    expect(calls).toEqual(['long 10,10', 'menu 10,10']);
    expect(g.crosshair).toBe(false);

    g.down(1, 10, 10);
    vi.advanceTimersByTime(600);
    g.move(1, 60, 10);
    g.up(1, 60, 10);
    expect(calls).toEqual(['long 10,10', 'menu 10,10', 'long 10,10']);
    expect(g.crosshair).toBe(true);
    vi.useRealTimers();
  });
});
