import { describe, expect, it } from 'vitest';
import { LAYOUTS, paneCount, planClose, planDrop, zoneAt, type Layout } from './layouts';

describe('layouts', () => {
  it('have cells that tile the unit square', () => {
    for (const [name, def] of Object.entries(LAYOUTS)) {
      const area = def.cells.reduce((sum, c) => sum + c.w * c.h, 0);
      expect(area, name).toBeCloseTo(1, 9);
    }
  });

  it('build balanced grids for four charts and up', () => {
    expect(LAYOUTS['4'].template).toBe("'a b' 'c d' / 1fr 1fr");
    // Three charts over two: six columns, each top chart spanning two and each bottom chart three.
    expect(LAYOUTS['5'].template).toBe("'a a b b c c' 'd d d e e e' / 1fr 1fr 1fr 1fr 1fr 1fr");
    expect(paneCount('9')).toBe(9);
    expect(LAYOUTS['16'].cells.at(-1)).toEqual({ x: 0.75, y: 0.75, w: 0.25, h: 0.25 });
  });
});

describe('zoneAt', () => {
  it('picks the nearest edge inside the edge band, else the centre', () => {
    expect(zoneAt(0.1, 0.5)).toBe('left');
    expect(zoneAt(0.95, 0.4)).toBe('right');
    expect(zoneAt(0.5, 0.05)).toBe('top');
    expect(zoneAt(0.3, 0.9)).toBe('bottom');
    expect(zoneAt(0.5, 0.5)).toBe('center');
  });
});

describe('planDrop', () => {
  const plan = (layout: Layout, target: number, zone: Parameters<typeof planDrop>[2]) => planDrop(layout, target, zone);

  it('replaces the symbol when dropped in the centre', () => {
    expect(plan('1', 0, 'center')).toBeNull();
  });

  it('splits one chart into two on the dropped side', () => {
    expect(plan('1', 0, 'right')).toEqual({ layout: '2v', slots: [0, 'new'] });
    expect(plan('1', 0, 'left')).toEqual({ layout: '2v', slots: ['new', 0] });
    expect(plan('1', 0, 'top')).toEqual({ layout: '2h', slots: ['new', 0] });
    expect(plan('1', 0, 'bottom')).toEqual({ layout: '2h', slots: [0, 'new'] });
  });

  it('turns two charts into the matching three-chart layout', () => {
    expect(plan('2v', 1, 'bottom')).toEqual({ layout: '3', slots: [0, 1, 'new'] });
    expect(plan('2v', 1, 'top')).toEqual({ layout: '3', slots: [0, 'new', 1] });
    expect(plan('2v', 0, 'top')).toEqual({ layout: '3r', slots: ['new', 1, 0] });
    expect(plan('2v', 0, 'right')).toEqual({ layout: '3v', slots: [0, 'new', 1] });
    expect(plan('2h', 1, 'right')).toEqual({ layout: '3t', slots: [0, 1, 'new'] });
    expect(plan('2h', 0, 'left')).toEqual({ layout: '3b', slots: ['new', 0, 1] });
    expect(plan('2h', 1, 'bottom')).toEqual({ layout: '3h', slots: [0, 1, 'new'] });
  });

  it('grows larger layouts by one chart and stops at sixteen', () => {
    expect(plan('3', 0, 'bottom')).toEqual({ layout: '4', slots: [0, 1, 'new', 2] });
    expect(plan('4', 3, 'right')?.layout).toBe('5');
    expect(plan('4', 3, 'right')?.slots).toHaveLength(5);
    expect(plan('16', 0, 'left')).toBeNull();
  });
});

describe('planClose', () => {
  it('keeps the remaining charts where they were', () => {
    expect(planClose('2v', 0)).toEqual({ layout: '1', slots: [1] });
    expect(planClose('3', 2)).toEqual({ layout: '2v', slots: [0, 1] });
    expect(planClose('3', 0)).toEqual({ layout: '2h', slots: [1, 2] });
    // In a 2×2 grid both neighbours of the closed chart fit equally well; the first candidate takes the space.
    expect(planClose('4', 3)).toEqual({ layout: '3r', slots: [0, 1, 2] });
    expect(planClose('4', 0)).toEqual({ layout: '3', slots: [2, 1, 3] });
    expect(planClose('3v', 1)).toEqual({ layout: '2v', slots: [0, 2] });
    expect(planClose('6', 5)?.slots).toEqual([0, 1, 2, 3, 4]);
  });

  it('has nothing to do for a single chart', () => {
    expect(planClose('1', 0)).toBeNull();
  });
});
