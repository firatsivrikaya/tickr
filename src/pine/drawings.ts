import type { ScriptBox, ScriptCell, ScriptLabel, ScriptLine, ScriptTable } from '../indicators/registry.ts';
import { fn, type Builtin } from './builtins.ts';
import { PineObject, PineRuntimeError, type Runtime } from './runtime.ts';
import { NA, PALETTE, isNa, num, toText } from './values.ts';

type Kind = 'line' | 'label' | 'box';
type Shape = { line: ScriptLine; label: ScriptLabel; box: ScriptBox };

// A line, label or box a script has drawn. Shared by reference like arrays, so a preview of the forming bar
// snapshots one before its first change and the runtime puts the snapshot back before the next run.
export class Drawing<K extends Kind = Kind> {
  readonly kind: K;
  readonly shape: Shape[K];
  private readonly rt: Runtime;

  constructor(rt: Runtime, kind: K, shape: Shape[K]) {
    this.rt = rt;
    this.kind = kind;
    this.shape = shape;
  }

  mutate(): Shape[K] {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const before = { ...this.shape };
      this.rt.journal.set(this, () => Object.assign(this.shape, before));
    }
    return this.shape;
  }
}

// A table a script pins to its pane. Shared by reference and undone after previews like lines and labels; cells are
// replaced rather than changed, so a snapshot only copies the list of them.
export class PineTable {
  readonly shape: ScriptTable;
  private readonly rt: Runtime;

  constructor(rt: Runtime, shape: ScriptTable) {
    this.rt = rt;
    this.shape = shape;
  }

  mutate(): ScriptTable {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const before = { ...this.shape, cells: this.shape.cells.slice(), merges: this.shape.merges.slice() };
      this.rt.journal.set(this, () => Object.assign(this.shape, before));
    }
    return this.shape;
  }
}

const fail = (message: string): never => {
  throw new PineRuntimeError(message, { line: 0, column: 0 });
};

const color = (v: unknown) => (typeof v === 'string' && v[0] === '#' ? v : null);
// A reader of Pine constants such as "text.align_center", giving "center", or null when the value isn't one of
// `allowed`. Each value is looked up once and kept, as setters read the same few on every bar.
function constants<T extends string>(prefix: string, allowed: readonly T[]) {
  const known = new Map<string, T | null>();
  return (v: unknown): T | null => {
    if (typeof v !== 'string') {
      return null;
    }
    let out = known.get(v);
    if (out === undefined) {
      const s = v.startsWith(prefix) ? v.slice(prefix.length) : '';
      out = (allowed as readonly string[]).includes(s) ? (s as T) : null;
      if (known.size < 64) {
        known.set(v, out);
      }
    }
    return out;
  };
}

const xloc = (v: unknown) => (v === 'xloc.bar_time' ? 'time' : 'bar');
const extendOf = constants('extend.', ['none', 'left', 'right', 'both'] as const);
const extend = (v: unknown) => extendOf(v) ?? 'none';
const lineStyleOf = constants('line.style_', ['solid', 'dashed', 'dotted', 'arrow_left', 'arrow_right', 'arrow_both'] as const);
const lineStyle = (v: unknown) => lineStyleOf(v) ?? 'solid';
const sizeOf = constants('size.', ['auto', 'tiny', 'small', 'normal', 'large', 'huge'] as const);
const size = (v: unknown) => sizeOf(v) ?? 'normal';
const alignOf = constants('text.align_', ['left', 'center', 'right'] as const);
const align = (v: unknown, fallback: 'left' | 'center' | 'right' = 'center') => alignOf(v) ?? fallback;
const valignOf = constants('text.align_', ['top', 'center', 'bottom'] as const);
const valign = (v: unknown) => valignOf(v) ?? 'center';
const LABEL_STYLES = [
  'none', 'xcross', 'cross', 'triangleup', 'triangledown', 'flag', 'circle', 'arrowup', 'arrowdown', 'label_up',
  'label_down', 'label_left', 'label_right', 'label_lower_left', 'label_lower_right', 'label_upper_left',
  'label_upper_right', 'label_center', 'square', 'diamond', 'text_outline',
] as const;
const labelStyleOf = constants('label.style_', LABEL_STYLES);
const labelStyle = (v: unknown) => labelStyleOf(v) ?? 'label_down';
const ylocOf = constants('yloc.', ['price', 'abovebar', 'belowbar'] as const);
const yloc = (v: unknown) => ylocOf(v) ?? 'price';

const isPoint = (v: unknown): v is PineObject => v instanceof PineObject && v.type === 'chart.point';
// Where a chart.point sits on the x axis an object uses: its time with xloc.bar_time, its bar index otherwise.
const pointX = (p: PineObject, loc: 'bar' | 'time') => num(loc === 'time' ? p.fields.time : p.fields.index);
const pointY = (p: PineObject) => num(p.fields.price);


function add<K extends Kind>(rt: Runtime, kind: K, shape: Shape[K]): Drawing<K> {
  const d = new Drawing(rt, kind, shape);
  const items = rt.drawings[kind].mutate();
  items.push(d);
  // Like Pine, a script keeps its newest objects up to its limit (max_lines_count and so on), dropping the oldest.
  while (items.length > rt.drawingLimits[kind]) {
    items.shift();
  }
  rt.work++;
  return d;
}

function of<K extends Kind>(v: unknown, kind: K): Drawing<K> | null {
  if (isNa(v)) {
    return null;
  }
  if (v instanceof Drawing && v.kind === kind) {
    return v as Drawing<K>;
  }
  return fail(`Expected a ${kind}`);
}

function remove(rt: Runtime, kind: Kind, v: unknown) {
  const d = of(v, kind);
  if (!d) {
    return NA;
  }
  const list = rt.drawings[kind];
  const at = list.items.indexOf(d);
  if (at >= 0) {
    list.mutate().splice(at, 1);
  }
  return NA;
}

// A setter `name(id, value…)` writing the given fields of the shape. Scripts call setters thousands of times a bar,
// so the values go through one reused array; no setter keeps it.
function setter<K extends Kind>(kind: K, params: string[], write: (s: Shape[K], a: unknown[]) => void): Builtin {
  const values = new Array<unknown>(params.length);
  return fn(['id', ...params], (a) => {
    const d = of(a[0], kind);
    if (d) {
      for (let k = 0; k < values.length; k++) {
        values[k] = a[k + 1];
      }
      write(d.mutate(), values);
    }
    return NA;
  });
}

const getter = <K extends Kind>(kind: K, read: (s: Shape[K]) => unknown): Builtin =>
  fn(['id'], (a) => {
    const d = of(a[0], kind);
    return d ? read(d.shape) : NA;
  });

const common = (kind: Kind): Record<string, Builtin> => ({
  delete: fn(['id'], (a, rt) => remove(rt, kind, a[0])),
  copy: fn(['id'], (a, rt) => {
    const d = of(a[0], kind);
    return d ? add(rt, kind, { ...d.shape }) : NA;
  }),
});

export const LINE: Record<string, Builtin> = {
  new: fn(
    ['x1', 'y1', 'x2', 'y2', 'xloc', 'extend', 'color', 'style', 'width', 'force_overlay'],
    (a, rt) => {
      const points = isPoint(a[0]) && isPoint(a[1]);
      const arg = (k: number) => a[k];
      const loc = xloc(arg(4));
      const [p1, p2] = [a[0], a[1]] as PineObject[];
      return add(rt, 'line', {
        x1: points ? pointX(p1, loc) : num(a[0]),
        y1: points ? pointY(p1) : num(a[1]),
        x2: points ? pointX(p2, loc) : num(a[2]),
        y2: points ? pointY(p2) : num(a[3]),
        xloc: loc,
        extend: extend(arg(5)),
        color: arg(6) === undefined ? PALETTE.blue : color(arg(6)),
        style: lineStyle(arg(7)),
        width: arg(8) === undefined ? 1 : num(arg(8)),
      });
    },
    { required: 2 },
  ),
  ...common('line'),
  set_first_point: setter('line', ['point'], (s, [p]) => {
    if (isPoint(p)) {
      [s.x1, s.y1] = [pointX(p, s.xloc), pointY(p)];
    }
  }),
  set_second_point: setter('line', ['point'], (s, [p]) => {
    if (isPoint(p)) {
      [s.x2, s.y2] = [pointX(p, s.xloc), pointY(p)];
    }
  }),
  set_x1: setter('line', ['x'], (s, [x]) => (s.x1 = num(x))),
  set_y1: setter('line', ['y'], (s, [y]) => (s.y1 = num(y))),
  set_x2: setter('line', ['x'], (s, [x]) => (s.x2 = num(x))),
  set_y2: setter('line', ['y'], (s, [y]) => (s.y2 = num(y))),
  set_xy1: setter('line', ['x', 'y'], (s, [x, y]) => ((s.x1 = num(x)), (s.y1 = num(y)))),
  set_xy2: setter('line', ['x', 'y'], (s, [x, y]) => ((s.x2 = num(x)), (s.y2 = num(y)))),
  set_xloc: setter('line', ['x1', 'x2', 'xloc'], (s, [x1, x2, loc]) => ((s.x1 = num(x1)), (s.x2 = num(x2)), (s.xloc = xloc(loc)))),
  set_extend: setter('line', ['extend'], (s, [e]) => (s.extend = extend(e))),
  set_color: setter('line', ['color'], (s, [c]) => (s.color = color(c))),
  set_style: setter('line', ['style'], (s, [st]) => (s.style = lineStyle(st))),
  set_width: setter('line', ['width'], (s, [w]) => (s.width = num(w))),
  get_x1: getter('line', (s) => s.x1),
  get_y1: getter('line', (s) => s.y1),
  get_x2: getter('line', (s) => s.x2),
  get_y2: getter('line', (s) => s.y2),
  get_price: fn(['id', 'x'], (a) => {
    const d = of(a[0], 'line');
    if (!d) {
      return NA;
    }
    const { x1, y1, x2, y2 } = d.shape;
    return x1 === x2 ? y1 : y1 + ((y2 - y1) * (num(a[1]) - x1)) / (x2 - x1);
  }),
};

export const LABEL: Record<string, Builtin> = {
  new: fn(
    ['x', 'y', 'text', 'xloc', 'yloc', 'color', 'style', 'textcolor', 'size', 'textalign', 'tooltip', 'text_font_family', 'force_overlay'],
    (a, rt) => {
      const point = isPoint(a[0]) ? a[0] : null;
      const arg = (k: number) => (point && k === 2 ? (a[2] ?? a[1]) : a[k]);
      const loc = xloc(arg(3));
      const text = arg(2);
      return add(rt, 'label', {
        x: point ? pointX(point, loc) : num(a[0]),
        y: point ? pointY(point) : num(a[1]),
        xloc: loc,
        yloc: yloc(arg(4)),
        text: isNa(text) || text === undefined ? '' : toText(text),
        color: arg(5) === undefined ? PALETTE.blue : color(arg(5)),
        style: labelStyle(arg(6)),
        textColor: arg(7) === undefined ? PALETTE.black : color(arg(7)),
        size: size(arg(8)),
        align: align(arg(9)),
      });
    },
    { required: 1 },
  ),
  ...common('label'),
  set_point: setter('label', ['point'], (s, [p]) => {
    if (isPoint(p)) {
      [s.x, s.y] = [pointX(p, s.xloc), pointY(p)];
    }
  }),
  set_x: setter('label', ['x'], (s, [x]) => (s.x = num(x))),
  set_y: setter('label', ['y'], (s, [y]) => (s.y = num(y))),
  set_xy: setter('label', ['x', 'y'], (s, [x, y]) => ((s.x = num(x)), (s.y = num(y)))),
  set_xloc: setter('label', ['x', 'xloc'], (s, [x, loc]) => ((s.x = num(x)), (s.xloc = xloc(loc)))),
  set_yloc: setter('label', ['yloc'], (s, [loc]) => (s.yloc = yloc(loc))),
  set_text: setter('label', ['text'], (s, [t]) => (s.text = isNa(t) ? '' : toText(t))),
  set_color: setter('label', ['color'], (s, [c]) => (s.color = color(c))),
  set_style: setter('label', ['style'], (s, [st]) => (s.style = labelStyle(st))),
  set_textcolor: setter('label', ['textcolor'], (s, [c]) => (s.textColor = color(c))),
  set_size: setter('label', ['size'], (s, [z]) => (s.size = size(z))),
  set_textalign: setter('label', ['textalign'], (s, [t]) => (s.align = align(t))),
  set_tooltip: setter('label', ['tooltip'], () => {}),
  get_x: getter('label', (s) => s.x),
  get_y: getter('label', (s) => s.y),
  get_text: getter('label', (s) => s.text),
};

export const BOX: Record<string, Builtin> = {
  new: fn(
    [
      'left', 'top', 'right', 'bottom', 'border_color', 'border_width', 'border_style', 'extend', 'xloc', 'bgcolor', 'text',
      'text_size', 'text_color', 'text_halign', 'text_valign', 'text_wrap', 'text_font_family', 'force_overlay',
    ],
    (a, rt) => {
      const points = isPoint(a[0]) && isPoint(a[1]);
      const arg = (k: number) => a[k];
      const loc = xloc(arg(8));
      const [tl, br] = [a[0], a[1]] as PineObject[];
      const text = arg(10);
      return add(rt, 'box', {
        left: points ? pointX(tl, loc) : num(a[0]),
        top: points ? pointY(tl) : num(a[1]),
        right: points ? pointX(br, loc) : num(a[2]),
        bottom: points ? pointY(br) : num(a[3]),
        borderColor: arg(4) === undefined ? PALETTE.blue : color(arg(4)),
        borderWidth: arg(5) === undefined ? 1 : num(arg(5)),
        borderStyle: lineStyle(arg(6)),
        extend: extend(arg(7)),
        xloc: loc,
        bgColor: arg(9) === undefined ? PALETTE.blue : color(arg(9)),
        text: isNa(text) || text === undefined ? '' : toText(text),
        textSize: size(arg(11)),
        textColor: arg(12) === undefined ? PALETTE.black : color(arg(12)),
        halign: align(arg(13)),
        valign: valign(arg(14)),
      });
    },
    { required: 2 },
  ),
  ...common('box'),
  set_top_left_point: setter('box', ['point'], (s, [p]) => {
    if (isPoint(p)) {
      [s.left, s.top] = [pointX(p, s.xloc), pointY(p)];
    }
  }),
  set_bottom_right_point: setter('box', ['point'], (s, [p]) => {
    if (isPoint(p)) {
      [s.right, s.bottom] = [pointX(p, s.xloc), pointY(p)];
    }
  }),
  set_left: setter('box', ['left'], (s, [v]) => (s.left = num(v))),
  set_top: setter('box', ['top'], (s, [v]) => (s.top = num(v))),
  set_right: setter('box', ['right'], (s, [v]) => (s.right = num(v))),
  set_bottom: setter('box', ['bottom'], (s, [v]) => (s.bottom = num(v))),
  set_lefttop: setter('box', ['left', 'top'], (s, [l, t]) => ((s.left = num(l)), (s.top = num(t)))),
  set_rightbottom: setter('box', ['right', 'bottom'], (s, [r, b]) => ((s.right = num(r)), (s.bottom = num(b)))),
  set_border_color: setter('box', ['color'], (s, [c]) => (s.borderColor = color(c))),
  set_border_width: setter('box', ['width'], (s, [w]) => (s.borderWidth = num(w))),
  set_border_style: setter('box', ['style'], (s, [st]) => (s.borderStyle = lineStyle(st))),
  set_extend: setter('box', ['extend'], (s, [e]) => (s.extend = extend(e))),
  set_bgcolor: setter('box', ['color'], (s, [c]) => (s.bgColor = color(c))),
  set_text: setter('box', ['text'], (s, [t]) => (s.text = isNa(t) ? '' : toText(t))),
  set_text_color: setter('box', ['color'], (s, [c]) => (s.textColor = color(c))),
  set_text_size: setter('box', ['size'], (s, [z]) => (s.textSize = size(z))),
  set_text_halign: setter('box', ['align'], (s, [t]) => (s.halign = align(t))),
  set_text_valign: setter('box', ['align'], (s, [t]) => (s.valign = valign(t))),
  get_left: getter('box', (s) => s.left),
  get_top: getter('box', (s) => s.top),
  get_right: getter('box', (s) => s.right),
  get_bottom: getter('box', (s) => s.bottom),
};

const POSITIONS = [
  'top_left', 'top_center', 'top_right', 'middle_left', 'middle_center', 'middle_right', 'bottom_left', 'bottom_center',
  'bottom_right',
] as const;
const positionOf = constants('position.', POSITIONS);
const position = (v: unknown) => positionOf(v) ?? 'top_right';

const tableOf = (v: unknown) => (isNa(v) ? null : v instanceof PineTable ? v : fail('Expected a table'));

// Writes one cell, keeping what the call leaves out; `undefined` means the argument wasn't given.
function writeCell(t: PineTable, column: unknown, row: unknown, change: Partial<ScriptCell>) {
  const s = t.shape;
  const c = Math.trunc(num(column));
  const r = Math.trunc(num(row));
  if (!(c >= 0 && c < s.columns && r >= 0 && r < s.rows)) {
    fail(`Cell (${c}, ${r}) is outside the ${s.columns}×${s.rows} table`);
  }
  const cells = t.mutate().cells;
  const before = cells[r * s.columns + c] ?? { text: '', textColor: PALETTE.black, bgColor: null, size: 'normal', halign: 'center', valign: 'center' };
  const next = { ...before };
  for (const [k, v] of Object.entries(change)) {
    if (v !== undefined) {
      (next as Record<string, unknown>)[k] = v;
    }
  }
  cells[r * s.columns + c] = next;
}

const given = <T>(v: unknown, read: (v: unknown) => T) => (v === undefined ? undefined : read(v));
const cellText = (v: unknown) => (isNa(v) ? '' : toText(v));

const tableSetter = (write: (s: ScriptTable, v: unknown) => void): Builtin =>
  fn(['table_id', 'value'], (a) => {
    const t = tableOf(a[0]);
    if (t) {
      write(t.mutate(), a[1]);
    }
    return NA;
  });

const cellSetter = (key: keyof ScriptCell, read: (v: unknown) => unknown): Builtin =>
  fn(['table_id', 'column', 'row', key === 'text' ? 'text' : 'value'], (a) => {
    const t = tableOf(a[0]);
    if (t) {
      writeCell(t, a[1], a[2], { [key]: read(a[3]) });
    }
    return NA;
  });

export const TABLE: Record<string, Builtin> = {
  new: fn(
    ['position', 'columns', 'rows', 'bgcolor', 'frame_color', 'frame_width', 'border_color', 'border_width', 'force_overlay'],
    (a, rt) => {
      const columns = Math.max(1, Math.trunc(num(a[1])) || 1);
      const rows = Math.max(1, Math.trunc(num(a[2])) || 1);
      const t = new PineTable(rt, {
        position: position(a[0]),
        columns,
        rows,
        bgColor: a[3] === undefined ? null : color(a[3]),
        frameColor: a[4] === undefined ? null : color(a[4]),
        frameWidth: a[5] === undefined ? 0 : num(a[5]),
        borderColor: a[6] === undefined ? null : color(a[6]),
        borderWidth: a[7] === undefined ? 0 : num(a[7]),
        cells: new Array<ScriptCell | null>(columns * rows).fill(null),
        merges: [],
      });
      // The newest table at a position is the one shown, so a table made on every bar doesn't pile up.
      const items = rt.drawings.table.mutate();
      const at = items.findIndex((x) => (x as PineTable).shape.position === t.shape.position);
      if (at >= 0) {
        items.splice(at, 1);
      }
      items.push(t);
      return t;
    },
    { required: 3 },
  ),
  cell: fn(
    [
      'table_id', 'column', 'row', 'text', 'width', 'height', 'text_color', 'text_halign', 'text_valign', 'text_size', 'bgcolor',
      'tooltip', 'text_font_family', 'text_formatting',
    ],
    (a) => {
      const t = tableOf(a[0]);
      if (!t) {
        return NA;
      }
      writeCell(t, a[1], a[2], {
        text: given(a[3], cellText) ?? '',
        textColor: given(a[6], color),
        halign: given(a[7], (v) => align(v)),
        valign: given(a[8], valign),
        size: given(a[9], size),
        bgColor: given(a[10], color),
      });
      return NA;
    },
    { required: 3 },
  ),
  clear: fn(['table_id', 'start_column', 'start_row', 'end_column', 'end_row'], (a) => {
    const t = tableOf(a[0]);
    if (!t) {
      return NA;
    }
    const s = t.mutate();
    // With only the table given, as v6 allows, the whole table clears.
    const whole = a[1] === undefined && a[2] === undefined;
    const c0 = whole ? 0 : Math.trunc(num(a[1] ?? 0));
    const r0 = whole ? 0 : Math.trunc(num(a[2] ?? 0));
    const c1 = whole ? s.columns - 1 : a[3] === undefined ? c0 : Math.trunc(num(a[3]));
    const r1 = whole ? s.rows - 1 : a[4] === undefined ? r0 : Math.trunc(num(a[4]));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r >= 0 && r < s.rows && c >= 0 && c < s.columns) {
          s.cells[r * s.columns + c] = null;
        }
      }
    }
    return NA;
  }, { required: 1 }),
  delete: fn(['table_id'], (a, rt) => {
    const t = tableOf(a[0]);
    const at = t ? rt.drawings.table.items.indexOf(t) : -1;
    if (at >= 0) {
      rt.drawings.table.mutate().splice(at, 1);
    }
    return NA;
  }),
  merge_cells: fn(['table_id', 'start_column', 'start_row', 'end_column', 'end_row'], (a) => {
    const t = tableOf(a[0]);
    if (t) {
      t.mutate().merges.push({ c0: num(a[1]), r0: num(a[2]), c1: num(a[3]), r1: num(a[4]) });
    }
    return NA;
  }),
  set_position: tableSetter((s, v) => (s.position = position(v))),
  set_bgcolor: tableSetter((s, v) => (s.bgColor = color(v))),
  set_border_color: tableSetter((s, v) => (s.borderColor = color(v))),
  set_border_width: tableSetter((s, v) => (s.borderWidth = num(v))),
  set_frame_color: tableSetter((s, v) => (s.frameColor = color(v))),
  set_frame_width: tableSetter((s, v) => (s.frameWidth = num(v))),
  cell_set_text: cellSetter('text', cellText),
  cell_set_text_color: cellSetter('textColor', color),
  cell_set_text_size: cellSetter('size', size),
  cell_set_text_halign: cellSetter('halign', (v) => align(v)),
  cell_set_text_valign: cellSetter('valign', valign),
  cell_set_bgcolor: cellSetter('bgColor', color),
  ...Object.fromEntries(['width', 'height', 'tooltip', 'text_font_family', 'text_formatting'].map((k) => [`cell_set_${k}`, fn(['table_id', 'column', 'row', 'value'], () => NA)])),
};

const point = (rt: Runtime, time: unknown, index: unknown, price: unknown) =>
  new PineObject(rt, 'chart.point', { time: num(time), index: num(index), price: num(price) });

export const CHART_POINT: Record<string, Builtin> = {
  new: fn(['time', 'index', 'price'], (a, rt) => point(rt, a[0], a[1], a[2])),
  from_index: fn(['index', 'price'], (a, rt) => point(rt, NA, a[0], a[1])),
  from_time: fn(['time', 'price'], (a, rt) => point(rt, a[0], NA, a[1])),
  now: fn(['price'], (a, rt) => point(rt, rt.bar.time, rt.barIndex, a[0] === undefined ? rt.bar.close : a[0]), { required: 0 }),
  copy: fn(['id'], (a, rt) => (isPoint(a[0]) ? point(rt, a[0].fields.time, a[0].fields.index, a[0].fields.price) : NA)),
};

// The chart.point forms, chosen by the compiler when a call's first argument is a point, with Pine's parameter names.
const fromPoints = (name: string, params: string[], xParams: string[]): Builtin => {
  const target = { line: LINE, label: LABEL, box: BOX }[name]!.new;
  return fn(
    params,
    (a, rt) => {
      // Lay the arguments out as the x/y form expects them, with the points standing in for the coordinates.
      const out: unknown[] = new Array(xParams.length).fill(undefined);
      params.forEach((p, k) => {
        const at = xParams.indexOf(p);
        if (at >= 0) {
          out[at] = a[k];
        }
      });
      out[0] = a[0];
      out[1] = a[1];
      return target.pure!(out, rt);
    },
    { required: 1 },
  );
};

LINE.new_from_points = fromPoints(
  'line',
  ['first_point', 'second_point', 'xloc', 'extend', 'color', 'style', 'width', 'force_overlay'],
  ['x1', 'y1', 'x2', 'y2', 'xloc', 'extend', 'color', 'style', 'width', 'force_overlay'],
);
LABEL.new_from_point = fromPoints(
  'label',
  ['point', 'text', 'xloc', 'yloc', 'color', 'style', 'textcolor', 'size', 'textalign', 'tooltip', 'text_font_family', 'force_overlay'],
  ['x', 'y', 'text', 'xloc', 'yloc', 'color', 'style', 'textcolor', 'size', 'textalign', 'tooltip', 'text_font_family', 'force_overlay'],
);
BOX.new_from_points = fromPoints(
  'box',
  [
    'top_left', 'bottom_right', 'border_color', 'border_width', 'border_style', 'extend', 'xloc', 'bgcolor', 'text', 'text_size',
    'text_color', 'text_halign', 'text_valign', 'text_wrap', 'text_font_family', 'force_overlay',
  ],
  [
    'left', 'top', 'right', 'bottom', 'border_color', 'border_width', 'border_style', 'extend', 'xloc', 'bgcolor', 'text',
    'text_size', 'text_color', 'text_halign', 'text_valign', 'text_wrap', 'text_font_family', 'force_overlay',
  ],
);
