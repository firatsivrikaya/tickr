export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LayoutDef {
  label: string;
  // CSS grid-template; areas are named a, b, c… in pane order.
  template: string;
  cells: Rect[];
}

const AREAS = 'abcdefghijklmnop';
const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const third = 1 / 3;

const FIXED = {
  '1': { label: 'Single chart', template: "'a' / 1fr", cells: [r(0, 0, 1, 1)] },
  '2v': { label: 'Two side by side', template: "'a b' / 1fr 1fr", cells: [r(0, 0, 0.5, 1), r(0.5, 0, 0.5, 1)] },
  '2h': { label: 'Two stacked', template: "'a' 'b' / 1fr", cells: [r(0, 0, 1, 0.5), r(0, 0.5, 1, 0.5)] },
  '3': {
    label: 'Three, large left',
    template: "'a b' 'a c' / 3fr 2fr",
    cells: [r(0, 0, 0.6, 1), r(0.6, 0, 0.4, 0.5), r(0.6, 0.5, 0.4, 0.5)],
  },
  '3r': {
    label: 'Three, large right',
    template: "'a b' 'c b' / 2fr 3fr",
    cells: [r(0, 0, 0.4, 0.5), r(0.4, 0, 0.6, 1), r(0, 0.5, 0.4, 0.5)],
  },
  '3t': {
    label: 'Three, large top',
    template: "'a a' 3fr 'b c' 2fr / 1fr 1fr",
    cells: [r(0, 0, 1, 0.6), r(0, 0.6, 0.5, 0.4), r(0.5, 0.6, 0.5, 0.4)],
  },
  '3b': {
    label: 'Three, large bottom',
    template: "'a b' 2fr 'c c' 3fr / 1fr 1fr",
    cells: [r(0, 0, 0.5, 0.4), r(0.5, 0, 0.5, 0.4), r(0, 0.4, 1, 0.6)],
  },
  '3v': {
    label: 'Three columns',
    template: "'a b c' / 1fr 1fr 1fr",
    cells: [r(0, 0, third, 1), r(third, 0, third, 1), r(2 * third, 0, third, 1)],
  },
  '3h': {
    label: 'Three rows',
    template: "'a' 'b' 'c' / 1fr",
    cells: [r(0, 0, 1, third), r(0, third, 1, third), r(0, 2 * third, 1, third)],
  },
} satisfies Record<string, LayoutDef>;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

// Four charts and up: balanced rows (2 rows up to 8, 3 up to 12, then 4), earlier rows taking any extra chart.
function grid(count: number): LayoutDef {
  const rows = count <= 8 ? 2 : count <= 12 ? 3 : 4;
  const perRow = Array.from({ length: rows }, (_, i) => Math.floor(count / rows) + (i < count % rows ? 1 : 0));
  const columns = perRow.reduce((a, b) => (a * b) / gcd(a, b));
  let next = 0;
  const areas: string[] = [];
  const cells: Rect[] = [];
  perRow.forEach((n, row) => {
    const span = columns / n;
    const names = Array.from({ length: n }, (_, i) => {
      cells.push(r(i / n, row / rows, 1 / n, 1 / rows));
      return Array(span).fill(AREAS[next++]).join(' ');
    });
    areas.push(`'${names.join(' ')}'`);
  });
  // The grid-template shorthand rejects repeat() once areas are named, so columns are spelled out.
  return { label: `${count} charts`, template: `${areas.join(' ')} / ${Array(columns).fill('1fr').join(' ')}`, cells };
}

const GRIDS = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(i + 4), grid(i + 4)])) as Record<
  `${4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16}`,
  LayoutDef
>;

export const LAYOUTS: Record<keyof typeof FIXED | keyof typeof GRIDS, LayoutDef> = { ...FIXED, ...GRIDS };
export type Layout = keyof typeof LAYOUTS;
export const isLayout = (value: unknown): value is Layout => typeof value === 'string' && value in LAYOUTS;
export const paneCount = (layout: Layout) => LAYOUTS[layout].cells.length;
export const areaName = (index: number) => AREAS[index];
export const MAX_PANES = AREAS.length;

export function layoutIcon(layout: Layout) {
  const rects = LAYOUTS[layout].cells
    .map((c) => `<rect x="${c.x * 20 + 0.6}" y="${c.y * 14 + 0.6}" width="${c.w * 20 - 1.2}" height="${c.h * 14 - 1.2}" rx="1"/>`)
    .join('');
  return `<svg viewBox="0 0 20 14" aria-hidden="true">${rects}</svg>`;
}

export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';
export type DropSlot = number | 'new';

export interface DropPlan {
  layout: Layout;
  // What goes in each grid area, in order: an existing pane's index, or 'new' for the dropped symbol.
  slots: DropSlot[];
}

export function zoneAt(fx: number, fy: number, edge = 0.25): DropZone {
  const distances: [DropZone, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ];
  const [zone, d] = distances.reduce((best, cur) => (cur[1] < best[1] ? cur : best));
  return d < edge ? zone : 'center';
}

export function splitRect(cell: Rect, zone: Exclude<DropZone, 'center'>): [kept: Rect, added: Rect] {
  const { x, y, w, h } = cell;
  if (zone === 'left') {
    return [r(x + w / 2, y, w / 2, h), r(x, y, w / 2, h)];
  }
  if (zone === 'right') {
    return [r(x, y, w / 2, h), r(x + w / 2, y, w / 2, h)];
  }
  if (zone === 'top') {
    return [r(x, y + h / 2, w, h / 2), r(x, y, w, h / 2)];
  }
  return [r(x, y, w, h / 2), r(x, y + h / 2, w, h / 2)];
}

const mismatch = (a: Rect, b: Rect) =>
  Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) + Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h);

function* permutations(n: number, prefix: number[] = []): Generator<number[]> {
  if (prefix.length === n) {
    yield prefix;
  }
  for (let i = 0; i < n; i++) {
    if (!prefix.includes(i)) {
      yield* permutations(n, [...prefix, i]);
    }
  }
}

function readingOrder(rects: Rect[]) {
  return rects
    .map((rect, i) => ({ i, cy: rect.y + rect.h / 2, cx: rect.x + rect.w / 2 }))
    .sort((a, b) => a.cy - b.cy || a.cx - b.cx)
    .map((p) => p.i);
}

// Splits the target pane in two along the drop edge, then picks the layout and pane arrangement whose cells come
// closest to that picture: an exact match when one exists (one chart → two, two → three), the nearest otherwise.
export function planDrop(layout: Layout, target: number, zone: DropZone): DropPlan | null {
  const cells = LAYOUTS[layout].cells;
  if (zone === 'center' || cells.length >= MAX_PANES || !cells[target]) {
    return null;
  }
  const [kept, added] = splitRect(cells[target], zone);
  const wanted = cells.map((c, i) => (i === target ? kept : c)).concat(added);
  const items: DropSlot[] = [...cells.map((_, i) => i), 'new'];
  let best: { plan: DropPlan; cost: number } | null = null;
  for (const [name, def] of Object.entries(LAYOUTS) as [Layout, LayoutDef][]) {
    if (def.cells.length !== wanted.length) {
      continue;
    }
    // Past four panes the permutations explode and the grids are uniform, so reading order is the natural fit.
    const orders = wanted.length > 4 ? [readingOrder(wanted)] : permutations(wanted.length);
    for (const order of orders) {
      const cost = order.reduce((sum, item, slot) => sum + mismatch(def.cells[slot], wanted[item]), 0);
      if (!best || cost < best.cost - 1e-9) {
        best = { plan: { layout: name, slots: order.map((i) => items[i]) }, cost };
      }
    }
  }
  return best?.plan ?? null;
}

const centreDistance = (a: Rect, b: Rect) => Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2));

// After closing a pane, the remaining panes keep their relative positions: pick the layout with one cell fewer and
// the arrangement whose cell centres sit closest to where those panes were.
export function planClose(layout: Layout, closed: number): DropPlan | null {
  const cells = LAYOUTS[layout].cells;
  if (cells.length < 2 || !cells[closed]) {
    return null;
  }
  const remaining = cells.map((c, i) => ({ c, i })).filter((p) => p.i !== closed);
  let best: { plan: DropPlan; cost: number } | null = null;
  for (const [name, def] of Object.entries(LAYOUTS) as [Layout, LayoutDef][]) {
    if (def.cells.length !== remaining.length) {
      continue;
    }
    const orders = remaining.length > 4 ? [readingOrder(remaining.map((p) => p.c))] : permutations(remaining.length);
    for (const order of orders) {
      const cost = order.reduce((sum, item, slot) => sum + centreDistance(def.cells[slot], remaining[item].c), 0);
      if (!best || cost < best.cost - 1e-9) {
        best = { plan: { layout: name, slots: order.map((i) => remaining[i].i) }, cost };
      }
    }
  }
  return best?.plan ?? null;
}
