import type { ScriptBox, ScriptLabel, ScriptLine } from '../indicators/registry.ts';
import { fn, type Builtin } from './builtins.ts';
import { PineRuntimeError, type Runtime } from './runtime.ts';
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

// Tables are accepted so scripts with dashboards run, but not drawn yet.
export class PineTable {}

const fail = (message: string): never => {
  throw new PineRuntimeError(message, { line: 0, column: 0 });
};

const color = (v: unknown) => (typeof v === 'string' && v[0] === '#' ? v : null);
const suffix = <T extends string>(v: unknown, prefix: string, allowed: readonly T[], fallback: T): T => {
  const s = typeof v === 'string' && v.startsWith(prefix) ? v.slice(prefix.length) : '';
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
};
const xloc = (v: unknown) => (v === 'xloc.bar_time' ? 'time' : 'bar');
const extend = (v: unknown) => suffix(v, 'extend.', ['none', 'left', 'right', 'both'] as const, 'none');
const lineStyle = (v: unknown) =>
  suffix(v, 'line.style_', ['solid', 'dashed', 'dotted', 'arrow_left', 'arrow_right', 'arrow_both'] as const, 'solid');
const size = (v: unknown) => suffix(v, 'size.', ['auto', 'tiny', 'small', 'normal', 'large', 'huge'] as const, 'normal');
const align = (v: unknown, fallback: 'left' | 'center' | 'right' = 'center') =>
  suffix(v, 'text.align_', ['left', 'center', 'right'] as const, fallback);
const valign = (v: unknown) => suffix(v, 'text.align_', ['top', 'center', 'bottom'] as const, 'center');
const LABEL_STYLES = [
  'none', 'xcross', 'cross', 'triangleup', 'triangledown', 'flag', 'circle', 'arrowup', 'arrowdown', 'label_up',
  'label_down', 'label_left', 'label_right', 'label_lower_left', 'label_lower_right', 'label_upper_left',
  'label_upper_right', 'label_center', 'square', 'diamond', 'text_outline',
] as const;
const labelStyle = (v: unknown) => suffix(v, 'label.style_', LABEL_STYLES, 'label_down');
const yloc = (v: unknown) => suffix(v, 'yloc.', ['price', 'abovebar', 'belowbar'] as const, 'price');

function add<K extends Kind>(rt: Runtime, kind: K, shape: Shape[K]): Drawing<K> {
  const d = new Drawing(rt, kind, shape);
  const items = rt.drawings[kind].mutate();
  items.push(d);
  // Like Pine, a script keeps its newest objects up to its limit (max_lines_count and so on), dropping the oldest.
  while (items.length > rt.drawingLimits[kind]) items.shift();
  rt.work++;
  return d;
}

function of<K extends Kind>(v: unknown, kind: K): Drawing<K> | null {
  if (isNa(v)) return null;
  if (v instanceof Drawing && v.kind === kind) return v as Drawing<K>;
  return fail(`Expected a ${kind}`);
}

function remove(rt: Runtime, kind: Kind, v: unknown) {
  const d = of(v, kind);
  if (!d) return NA;
  const list = rt.drawings[kind];
  const at = list.items.indexOf(d);
  if (at >= 0) list.mutate().splice(at, 1);
  return NA;
}

// A setter `name(id, value…)` writing the given fields of the shape.
function setter<K extends Kind>(kind: K, params: string[], write: (s: Shape[K], a: unknown[]) => void): Builtin {
  return fn(['id', ...params], (a) => {
    const d = of(a[0], kind);
    if (d) write(d.mutate(), a.slice(1));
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
      if (typeof a[0] === 'object' && a[0] !== null) fail('line.new() with chart.point isn’t supported; pass x and y values');
      return add(rt, 'line', {
        x1: num(a[0]),
        y1: num(a[1]),
        x2: num(a[2]),
        y2: num(a[3]),
        xloc: xloc(a[4]),
        extend: extend(a[5]),
        color: a[6] === undefined ? PALETTE.blue : color(a[6]),
        style: lineStyle(a[7]),
        width: a[8] === undefined ? 1 : num(a[8]),
      });
    },
    { required: 4 },
  ),
  ...common('line'),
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
    if (!d) return NA;
    const { x1, y1, x2, y2 } = d.shape;
    return x1 === x2 ? y1 : y1 + ((y2 - y1) * (num(a[1]) - x1)) / (x2 - x1);
  }),
};

export const LABEL: Record<string, Builtin> = {
  new: fn(
    ['x', 'y', 'text', 'xloc', 'yloc', 'color', 'style', 'textcolor', 'size', 'textalign', 'tooltip', 'text_font_family', 'force_overlay'],
    (a, rt) => {
      if (typeof a[0] === 'object' && a[0] !== null) fail('label.new() with chart.point isn’t supported; pass x and y values');
      return add(rt, 'label', {
        x: num(a[0]),
        y: num(a[1]),
        xloc: xloc(a[3]),
        yloc: yloc(a[4]),
        text: isNa(a[2]) || a[2] === undefined ? '' : toText(a[2]),
        color: a[5] === undefined ? PALETTE.blue : color(a[5]),
        style: labelStyle(a[6]),
        textColor: a[7] === undefined ? PALETTE.black : color(a[7]),
        size: size(a[8]),
        align: align(a[9]),
      });
    },
    { required: 2 },
  ),
  ...common('label'),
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
      if (typeof a[0] === 'object' && a[0] !== null) fail('box.new() with chart.point isn’t supported; pass x and y values');
      return add(rt, 'box', {
        left: num(a[0]),
        top: num(a[1]),
        right: num(a[2]),
        bottom: num(a[3]),
        borderColor: a[4] === undefined ? PALETTE.blue : color(a[4]),
        borderWidth: a[5] === undefined ? 1 : num(a[5]),
        borderStyle: lineStyle(a[6]),
        extend: extend(a[7]),
        xloc: xloc(a[8]),
        bgColor: a[9] === undefined ? PALETTE.blue : color(a[9]),
        text: isNa(a[10]) || a[10] === undefined ? '' : toText(a[10]),
        textSize: size(a[11]),
        textColor: a[12] === undefined ? PALETTE.black : color(a[12]),
        halign: align(a[13]),
        valign: valign(a[14]),
      });
    },
    { required: 4 },
  ),
  ...common('box'),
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

const ignored = (params: string[]) => fn(params, () => NA, { variadic: true, required: 0 });

export const TABLE: Record<string, Builtin> = {
  new: fn(
    ['position', 'columns', 'rows', 'bgcolor', 'frame_color', 'frame_width', 'border_color', 'border_width', 'force_overlay'],
    () => new PineTable(),
    { required: 0 },
  ),
  cell: ignored([
    'table_id', 'column', 'row', 'text', 'width', 'height', 'text_color', 'text_halign', 'text_valign', 'text_size', 'bgcolor',
    'tooltip', 'text_font_family', 'text_formatting',
  ]),
  clear: ignored(['table_id']),
  delete: ignored(['table_id']),
  merge_cells: ignored(['table_id']),
  set_position: ignored(['table_id']),
  set_bgcolor: ignored(['table_id']),
  set_border_color: ignored(['table_id']),
  set_border_width: ignored(['table_id']),
  set_frame_color: ignored(['table_id']),
  set_frame_width: ignored(['table_id']),
  ...Object.fromEntries(
    ['text', 'text_color', 'text_size', 'text_halign', 'text_valign', 'bgcolor', 'width', 'height', 'tooltip', 'text_font_family'].map((k) => [
      `cell_set_${k}`,
      ignored(['table_id']),
    ]),
  ),
};
