import { describe, expect, it } from 'vitest';
import { groupItems, moveItems, parseGroups, pickedItems, treeRows, ungroup, within, type DrawingGroups, type TreeRow } from './drawingGroups';
import { merge3 } from './jsonMerge';

const drawings = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
const held: DrawingGroups = {
  groups: [{ id: 'out', name: 'Outer' }, { id: 'in', name: 'Inner', parent: 'out' }],
  members: { b: 'out', c: 'in' },
};
const all = new Set(drawings.map((d) => d.id));
const outline = (rows: TreeRow<{ id: string }>[]) =>
  rows.map((r) => `${'  '.repeat(r.depth)}${r.kind === 'group' ? `${r.group.id}(${r.drawings.length})` : r.drawing.id}`);

describe('drawing groups', () => {
  it('list nested groups where their first drawing would be, and only those with drawings', () => {
    expect(outline(treeRows(held, drawings, new Set()))).toEqual(['a', 'out(2)', '  b', '  in(1)', '    c', 'd']);
    expect(outline(treeRows(held, drawings, new Set(['in'])))).toEqual(['a', 'out(2)', '  b', '  in(1)', 'd']);
    expect(outline(treeRows(held, drawings.slice(0, 1), new Set()))).toEqual(['a']);
  });

  it('take a selection as whole groups and the drawings beside them', () => {
    expect(pickedItems(held, drawings, new Set(['b', 'c', 'd']))).toEqual({ groups: ['out'], drawings: ['d'] });
    expect(pickedItems(held, drawings, new Set(['a', 'c']))).toEqual({ groups: ['in'], drawings: ['a'] });
  });

  it('nest a new group where everything in it was', () => {
    const next = groupItems(held, { groups: ['in'], drawings: ['b'] }, 'New', all);
    const made = next.groups.at(-1)!;
    expect(made).toMatchObject({ name: 'New', parent: 'out' });
    expect(next.groups.find((g) => g.id === 'in')?.parent).toBe(made.id);
    expect(next.members).toEqual({ b: made.id, c: 'in' });
  });

  it('never go inside themselves', () => {
    expect(moveItems(held, { groups: ['out'], drawings: [] }, 'in')).toEqual(held);
  });

  it('hand what they hold to the group above when taken apart', () => {
    expect(ungroup(held, 'in')).toEqual({ groups: [{ id: 'out', name: 'Outer' }], members: { b: 'out', c: 'out' } });
    expect(ungroup(held, 'out')).toEqual({ groups: [{ id: 'in', name: 'Inner' }], members: { c: 'in' } });
  });

  it('keep what two devices each did, and cut the loop when each nested one group in the other', () => {
    const base: DrawingGroups = { groups: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }], members: { a: 'x', b: 'y' } };
    const one = moveItems(moveItems(base, { groups: ['x'], drawings: [] }, 'y'), { groups: [], drawings: ['c'] }, 'x');
    const two = moveItems(moveItems(base, { groups: ['y'], drawings: [] }, 'x'), { groups: [], drawings: ['d'] }, 'y');
    const merged = parseGroups(merge3(base, one, two));
    expect(merged.members).toEqual({ a: 'x', b: 'y', c: 'x', d: 'y' });
    expect(within(merged, 'x', 'y') && within(merged, 'y', 'x')).toBe(false);
    expect(treeRows(merged, drawings, new Set()).filter((r) => r.kind === 'drawing')).toHaveLength(4);
  });

  it('read anything stored without failing', () => {
    expect(parseGroups(null)).toEqual({ groups: [], members: {} });
    expect(parseGroups({ groups: [null, { id: 1 }, { id: 'g', name: 'G', parent: 'gone' }], members: { a: 'g', b: 'gone', c: 3 } })).toEqual({
      groups: [{ id: 'g', name: 'G' }],
      members: { a: 'g' },
    });
  });
});
