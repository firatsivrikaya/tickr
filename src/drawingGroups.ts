import { newId } from './chart/drawings';
import { drawingGroupsKey } from './keys';
import { read, write } from './storage';

export interface DrawingGroup {
  id: string;
  name: string;
  parent?: string;
}

export interface DrawingGroups {
  groups: DrawingGroup[];
  // The group each grouped drawing is in, by the drawing's id.
  members: Record<string, string>;
}

export type TreeRow<T> =
  | { kind: 'group'; depth: number; group: DrawingGroup; drawings: T[]; folded: boolean }
  | { kind: 'drawing'; depth: number; drawing: T };

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

// Two devices can each put one group into the other, so a merge may hand back a loop. One of its links is cut.
export function parseGroups(value: unknown): DrawingGroups {
  const stored = (value && typeof value === 'object' ? value : {}) as Partial<DrawingGroups>;
  const groups = new Map<string, DrawingGroup>();
  for (const g of Array.isArray(stored.groups) ? stored.groups : []) {
    if (isText(g?.id) && isText(g.name)) {
      groups.set(g.id, { id: g.id, name: g.name, ...(isText(g.parent) ? { parent: g.parent } : {}) });
    }
  }
  for (const id of [...groups.keys()].sort()) {
    const seen = new Set<string>();
    let at = groups.get(id);
    while (at) {
      seen.add(at.id);
      if (at.parent !== undefined && (seen.has(at.parent) || !groups.has(at.parent))) {
        delete at.parent;
      }
      at = at.parent === undefined ? undefined : groups.get(at.parent);
    }
  }
  const members = stored.members && typeof stored.members === 'object' ? Object.entries(stored.members) : [];
  return { groups: [...groups.values()], members: Object.fromEntries(members.filter(([, g]) => isText(g) && groups.has(g))) };
}

// Kept beside the drawings rather than in them: a tab or device that knows nothing of groups rewrites every drawing it
// holds, and leaves a key it doesn't know alone.
export const loadGroups = (symbol: string) => parseGroups(read(drawingGroupsKey(symbol)));
export const saveGroups = (symbol: string, held: DrawingGroups) => write(drawingGroupsKey(symbol), held);

export const groupById = (held: DrawingGroups, id: string | undefined) => held.groups.find((g) => g.id === id);

export function within(held: DrawingGroups, id: string | undefined, group: string): boolean {
  for (let at = id; at !== undefined; at = groupById(held, at)?.parent) {
    if (at === group) {
      return true;
    }
  }
  return false;
}

// Rows keep the drawings' order; a group sits where the first drawing in it would, and one with none isn't listed.
export function treeRows<T extends { id: string }>(held: DrawingGroups, drawings: T[], folded: ReadonlySet<string>): TreeRow<T>[] {
  type Node = { group: DrawingGroup; items: (Node | T)[]; drawings: T[] };
  const top: (Node | T)[] = [];
  const nodes = new Map<string, Node>();
  const nodeOf = (id: string | undefined): Node | undefined => {
    const group = groupById(held, id);
    if (!group) {
      return undefined;
    }
    let node = nodes.get(group.id);
    if (!node) {
      node = { group, items: [], drawings: [] };
      nodes.set(group.id, node);
      (nodeOf(group.parent)?.items ?? top).push(node);
    }
    return node;
  };
  for (const d of drawings) {
    const home = nodeOf(held.members[d.id]);
    (home?.items ?? top).push(d);
    for (let at = home; at; at = nodeOf(at.group.parent)) {
      at.drawings.push(d);
    }
  }
  const out: TreeRow<T>[] = [];
  const list = (items: (Node | T)[], depth: number) => {
    for (const item of items) {
      if (!('items' in item)) {
        out.push({ kind: 'drawing', depth, drawing: item });
        continue;
      }
      const closed = folded.has(item.group.id);
      out.push({ kind: 'group', depth, group: item.group, drawings: item.drawings, folded: closed });
      if (!closed) {
        list(item.items, depth + 1);
      }
    }
  };
  list(top, 0);
  return out;
}

export interface Picked {
  groups: string[];
  drawings: string[];
}

// What a set of drawings amounts to: the outermost groups picked whole, and the drawings picked besides them.
export function pickedItems<T extends { id: string }>(held: DrawingGroups, drawings: T[], ids: ReadonlySet<string>): Picked {
  const whole = treeRows(held, drawings, new Set()).flatMap((r) =>
    r.kind === 'group' && r.drawings.every((d) => ids.has(d.id)) ? [r.group.id] : [],
  );
  return {
    groups: whole.filter((id) => !whole.some((other) => other !== id && within(held, id, other))),
    drawings: drawings.flatMap((d) => (ids.has(d.id) && !whole.some((g) => within(held, held.members[d.id], g)) ? [d.id] : [])),
  };
}

const homesOf = (held: DrawingGroups, items: Picked) => [
  ...items.groups.map((id) => groupById(held, id)?.parent),
  ...items.drawings.map((id) => held.members[id]),
];

export function moveItems(held: DrawingGroups, items: Picked, to: string | undefined): DrawingGroups {
  const moved = items.groups.filter((id) => !within(held, to, id));
  const members = { ...held.members };
  for (const id of items.drawings) {
    if (to === undefined) {
      delete members[id];
    } else {
      members[id] = to;
    }
  }
  return {
    groups: held.groups.map((g) => {
      if (!moved.includes(g.id)) {
        return g;
      }
      return to === undefined ? { id: g.id, name: g.name } : { ...g, parent: to };
    }),
    members,
  };
}

// The new group goes where everything in it was, or to the top if that was in different places.
export function groupItems(held: DrawingGroups, items: Picked, name: string, existing: ReadonlySet<string>): DrawingGroups {
  const homes = new Set(homesOf(held, items));
  const parent = homes.size === 1 ? [...homes][0] : undefined;
  const group: DrawingGroup = { id: newId(), name, ...(parent === undefined ? {} : { parent }) };
  const members = Object.fromEntries(Object.entries(held.members).filter(([id]) => existing.has(id)));
  return moveItems({ groups: [...held.groups, group], members }, items, group.id);
}

export function ungroup(held: DrawingGroups, id: string): DrawingGroups {
  const parent = groupById(held, id)?.parent;
  const inside = {
    groups: held.groups.flatMap((g) => (g.parent === id ? [g.id] : [])),
    drawings: Object.keys(held.members).filter((d) => held.members[d] === id),
  };
  const out = moveItems(held, inside, parent);
  return { ...out, groups: out.groups.filter((g) => g.id !== id) };
}

export const renameGroup = (held: DrawingGroups, id: string, name: string): DrawingGroups => ({
  ...held,
  groups: held.groups.map((g) => (g.id === id ? { ...g, name } : g)),
});

export function newName(held: DrawingGroups) {
  const taken = new Set(held.groups.map((g) => g.name));
  let n = 1;
  while (taken.has(`Group ${n}`)) {
    n++;
  }
  return `Group ${n}`;
}
