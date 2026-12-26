import { describe, expect, it } from 'vitest';
import { dividers, LAYOUTS, moveDivider, paneCount, parseSplits, placeCells, zoneAt, type Layout } from './layouts';
import { planClose, planDrop } from './layoutPlans';

describe('layouts', () => {
  it('have cells that tile the unit square', () => {
    for (const [name, def] of Object.entries(LAYOUTS)) {
      const area = def.cells.reduce((sum, c) => sum + c.w * c.h, 0);
      expect(area, name).toBeCloseTo(1, 9);
    }
  });

  it('build balanced grids for four charts and up', () => {
    expect(LAYOUTS['5'].cells.map((c) => c.y)).toEqual([0, 0, 0, 0.5, 0.5]);
    expect(paneCount('9')).toBe(9);
    expect(LAYOUTS['16'].cells.at(-1)).toEqual({ x: 0.75, y: 0.75, w: 0.25, h: 0.25 });
  });
});

describe('dividers', () => {
  const names = Object.keys(LAYOUTS) as Layout[];

  it('rebuild every layout from its own lines', () => {
    for (const name of names) {
      placeCells(name, null).forEach((c, i) => {
        const plain = LAYOUTS[name].cells[i];
        for (const k of ['x', 'y', 'w', 'h'] as const) {
          expect(c[k], `${name} ${i} ${k}`).toBeCloseTo(plain[k], 9);
        }
      });
    }
  });

  it('join lines that run through the whole grid and split those that do not', () => {
    expect(dividers('1')).toEqual([]);
    expect(dividers('4')).toHaveLength(2);
    expect(dividers('3')).toHaveLength(2);
    expect(dividers('5').map((d) => d.axis)).toEqual(['x', 'x', 'x', 'y']);
  });

  it('keep the charts tiled and no smaller than asked while a line moves', () => {
    for (const name of names) {
      dividers(name).forEach((_, i) => {
        for (const to of [-1, 0.3, 2]) {
          const splits = moveDivider(name, null, i, to, 0.05);
          const cells = placeCells(name, splits);
          expect(cells.reduce((sum, c) => sum + c.w * c.h, 0), name).toBeCloseTo(1, 9);
          expect(Math.min(...cells.flatMap((c) => [c.w, c.h]))).toBeGreaterThan(0.049);
          expect(parseSplits(splits, name)).toEqual(splits);
        }
      });
    }
  });

  it('drop stored places that do not fit the layout', () => {
    expect(parseSplits([0.4], '2v')).toEqual([0.4]);
    expect(parseSplits([0.4, 0.2], '2v')).toBeNull();
    expect(parseSplits([1.4], '2v')).toBeNull();
    expect(parseSplits(['a'], '2v')).toBeNull();
    expect(parseSplits(undefined, '2v')).toBeNull();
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
    expect(planClose('4', 3)).toEqual({ layout: '3r', slots: [0, 1, 2] });
    expect(planClose('4', 0)).toEqual({ layout: '3', slots: [2, 1, 3] });
    expect(planClose('3v', 1)).toEqual({ layout: '2v', slots: [0, 2] });
    expect(planClose('6', 5)?.slots).toEqual([0, 1, 2, 3, 4]);
  });

  it('has nothing to do for a single chart', () => {
    expect(planClose('1', 0)).toBeNull();
  });
});
