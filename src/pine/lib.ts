import { Sum } from '../indicators/kernels.ts';
import { fn, site, type Builtin, type BuiltinValue } from './builtins.ts';
import { PineArray, PineMap, PineRuntimeError, room, type Runtime } from './runtime.ts';
import { MATRIX } from './matrix.ts';
import { BOX, CHART_POINT, LABEL, LINE, TABLE } from './drawings.ts';
import { STRATEGY, STRATEGY_VALUES } from './strategy.ts';
import { bucketOf, bucketStart, parseTimeframe, type Timeframe } from './timeframes.ts';
import { rolling, TA, TA_VALUES } from './ta.ts';
import { exchangeZone, formatTime, fromWallClock, inSession, parseDate, wallClock } from './zones.ts';
import {
  NA,
  PALETTE,
  alphaOf,
  formatNumber,
  gradient,
  isNa,
  num,
  parseColor,
  rgba,
  toText,
  truthy,
  withTransparency,
} from './values.ts';

export const fail = (message: string): never => {
  throw new PineRuntimeError(message, { line: 0, column: 0 });
};

const MINTICK = 1e-8;

const round = (x: number, digits?: unknown) => {
  if (digits === undefined || isNa(digits)) {
    return Math.sign(x) * Math.round(Math.abs(x));
  }
  const f = 10 ** num(digits);
  return (Math.sign(x) * Math.round(Math.abs(x) * f)) / f;
};

const variadic = (f: (xs: number[]) => number): Builtin => ({
  params: ['number0', 'number1'],
  variadic: true,
  required: 1,
  pure: (a) => {
    const xs = a as number[];
    for (let k = 0; k < xs.length; k++) {
      if (typeof xs[k] !== 'number') {
        xs[k] = num(xs[k]);
      }
    }
    return f(xs);
  },
});

const math1 = (f: (x: number) => number) => fn(['number'], (a) => f(num(a[0])));

const MATH: Record<string, Builtin> = {
  abs: math1(Math.abs),
  acos: math1(Math.acos),
  asin: math1(Math.asin),
  atan: math1(Math.atan),
  ceil: math1(Math.ceil),
  floor: math1(Math.floor),
  cos: math1(Math.cos),
  sin: math1(Math.sin),
  tan: math1(Math.tan),
  exp: math1(Math.exp),
  log: math1(Math.log),
  log10: math1(Math.log10),
  sqrt: math1(Math.sqrt),
  sign: math1(Math.sign),
  todegrees: math1((x) => (x * 180) / Math.PI),
  toradians: math1((x) => (x * Math.PI) / 180),
  round_to_mintick: fn(['number'], (a, rt) => {
    const tick = Number.isFinite(rt.mintick) ? rt.mintick : MINTICK;
    return Math.round(num(a[0]) / tick) * tick;
  }),
  round: fn(['number', 'precision'], (a) => round(num(a[0]), a[1]), { required: 1 }),
  pow: fn(['base', 'exponent'], (a) => num(a[0]) ** num(a[1])),
  max: variadic((xs) => Math.max(...xs)),
  min: variadic((xs) => Math.min(...xs)),
  avg: variadic((xs) => xs.reduce((s, x) => s + x, 0) / xs.length),
  random: fn(['min', 'max', 'seed'], (a, rt) => rt.random(a[0] === undefined ? 0 : num(a[0]), a[1] === undefined ? 1 : num(a[1])), {
    required: 0,
  }),
  sum: site(['source', 'length'], (): Parameters<typeof rolling>[0] => ({}), (a, rt, s) => {
    const n = Math.round(num(a[1]));
    if (!(n >= 1)) {
      return NA;
    }
    return rolling(s, n, num(a[0]), rt, (k) => new Sum(k));
  }),
};

const asArray = (v: unknown): PineArray => (v instanceof PineArray ? v : fail('Array is na or not an array'));

const at = (arr: PineArray, i: unknown) => {
  const n = arr.items.length;
  let k = Math.trunc(num(i));
  if (k < 0) {
    k += n;
  }
  if (!(k >= 0 && k < n)) {
    fail(`Index ${num(i)} is out of bounds; array size is ${n}`);
  }
  return k;
};

const numbers = (arr: PineArray) => {
  const xs: number[] = [];
  for (const v of arr.items) {
    const x = num(v);
    if (!Number.isNaN(x)) {
      xs.push(x);
    }
  }
  return xs;
};

const total = (arr: PineArray) => {
  let sum = 0;
  let count = 0;
  for (const v of arr.items) {
    const x = num(v);
    if (!Number.isNaN(x)) {
      sum += x;
      count++;
    }
  }
  return { sum, count };
};

// The nth smallest number (or largest, with `sign` -1); the extreme itself needs no sorted copy.
const ranked = (arr: PineArray, nth: unknown, sign: number) => {
  const k = nth === undefined ? 0 : num(nth);
  if (k !== 0) {
    return numbers(arr).sort((x, y) => sign * (x - y))[k] ?? NA;
  }
  let best = NA;
  for (const v of arr.items) {
    const x = num(v);
    if (sign * x < sign * best || (Number.isNaN(best) && !Number.isNaN(x))) {
      best = x;
    }
  }
  return best;
};

const stats = (xs: number[], biased: boolean) => {
  const n = xs.length;
  if (n === 0) {
    return { mean: NA, variance: NA };
  }
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const ss = xs.reduce((s, x) => s + (x - mean) ** 2, 0);
  return { mean, variance: biased ? ss / n : n > 1 ? ss / (n - 1) : NA };
};

const median = (xs: number[]) => {
  if (xs.length === 0) {
    return NA;
  }
  const s = xs.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// TradingView's percentiles, as measured against it: na elements sort after every number but count toward the length,
// a rank that falls on one gives na, and so does any interpolation once the array holds one.
const percentileParts = (arr: PineArray, percentage: number) => {
  if (percentage < 0 || percentage > 100) {
    fail('The percentage must be between 0 and 100');
  }
  const sorted = numbers(arr).sort((x, y) => x - y);
  return { sorted, n: arr.items.length, at: (i: number) => sorted[i] ?? NA };
};

const linearPercentile = (arr: PineArray, percentage: number) => {
  if (Number.isNaN(percentage) || arr.items.length === 0) {
    return NA;
  }
  const { sorted, n, at } = percentileParts(arr, percentage);
  const k = (percentage * n) / 100 - 0.5;
  if (k <= 0) {
    return at(0);
  }
  if (k >= n - 1) {
    return at(n - 1);
  }
  const i = Math.floor(k);
  const f = k - i;
  if (f === 0) {
    return at(i);
  }
  return sorted.length < n ? NA : sorted[i] * (1 - f) + sorted[i + 1] * f;
};

const nearestRankPercentile = (arr: PineArray, percentage: number) => {
  if (arr.items.length === 0) {
    return NA;
  }
  const p = Number.isNaN(percentage) ? 0 : percentage;
  const { n, at } = percentileParts(arr, p);
  return at(Math.max(1, Math.ceil((p / 100) * n)) - 1);
};

const grow = (arr: PineArray, rt: Runtime, extra: number) => {
  room(rt, arr.items.length, extra);
  return arr.mutate();
};

const make = (a: unknown[], rt: Runtime) => {
  const n = a[0] === undefined ? 0 : Math.max(0, Math.trunc(num(a[0])) || 0);
  room(rt, 0, n);
  return new PineArray(rt, new Array<unknown>(n).fill(a[1] === undefined ? NA : a[1]));
};

const newArray = fn(['size', 'initial_value'], make, { required: 0 });

const lowerBound = (xs: number[], v: number) => {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

const asMap = (v: unknown): PineMap => (v instanceof PineMap ? v : fail('Map is na or not a map'));

const MAP: Record<string, Builtin> = {
  new: fn([], (_, rt) => new PineMap(rt, new Map())),
  put: fn(['id', 'key', 'value'], (a, rt) => {
    const m = asMap(a[0]);
    const before = m.entries.get(a[1]);
    if (before === undefined) {
      room(rt, m.entries.size, 1);
    }
    m.mutate().set(a[1], a[2]);
    return before ?? NA;
  }),
  get: fn(['id', 'key'], (a) => asMap(a[0]).entries.get(a[1]) ?? NA),
  contains: fn(['id', 'key'], (a) => asMap(a[0]).entries.has(a[1])),
  remove: fn(['id', 'key'], (a) => {
    const m = asMap(a[0]);
    const before = m.entries.get(a[1]);
    if (before !== undefined) {
      m.mutate().delete(a[1]);
    }
    return before ?? NA;
  }),
  size: fn(['id'], (a) => asMap(a[0]).entries.size),
  clear: fn(['id'], (a) => {
    asMap(a[0]).mutate().clear();
    return NA;
  }),
  keys: fn(['id'], (a, rt) => new PineArray(rt, [...asMap(a[0]).entries.keys()])),
  values: fn(['id'], (a, rt) => new PineArray(rt, [...asMap(a[0]).entries.values()])),
  copy: fn(['id'], (a, rt) => new PineMap(rt, new Map(asMap(a[0]).entries))),
  put_all: fn(['id', 'id2'], (a, rt) => {
    const m = asMap(a[0]);
    const from = asMap(a[1]);
    room(rt, m.entries.size, from.entries.size);
    const entries = m.mutate();
    for (const [k, v] of from.entries) {
      entries.set(k, v);
    }
    return NA;
  }),
};

const ARRAY: Record<string, Builtin> = {
  new: newArray,
  new_float: newArray,
  new_int: newArray,
  new_bool: newArray,
  new_string: newArray,
  new_color: newArray,
  new_line: newArray,
  new_label: newArray,
  new_box: newArray,
  new_table: newArray,
  new_linefill: newArray,
  from: {
    params: ['arg0'],
    variadic: true,
    required: 0,
    pure: (a, rt) => {
      room(rt, 0, a.length);
      return new PineArray(rt, a.slice());
    },
  },
  size: fn(['id'], (a) => asArray(a[0]).items.length),
  get: fn(['id', 'index'], (a) => {
    const arr = asArray(a[0]);
    return arr.items[at(arr, a[1])];
  }),
  set: fn(['id', 'index', 'value'], (a) => {
    const arr = asArray(a[0]);
    arr.mutate()[at(arr, a[1])] = a[2];
    return NA;
  }),
  push: fn(['id', 'value'], (a, rt) => {
    grow(asArray(a[0]), rt, 1).push(a[1]);
    return NA;
  }),
  unshift: fn(['id', 'value'], (a, rt) => {
    grow(asArray(a[0]), rt, 1).unshift(a[1]);
    return NA;
  }),
  pop: fn(['id'], (a) => {
    const arr = asArray(a[0]);
    if (arr.items.length === 0) {
      fail('Cannot pop from an empty array');
    }
    return arr.mutate().pop();
  }),
  shift: fn(['id'], (a) => {
    const arr = asArray(a[0]);
    if (arr.items.length === 0) {
      fail('Cannot shift from an empty array');
    }
    return arr.mutate().shift();
  }),
  insert: fn(['id', 'index', 'value'], (a, rt) => {
    const arr = asArray(a[0]);
    const k = Math.trunc(num(a[1]));
    if (!(k >= 0 && k <= arr.items.length)) {
      fail(`Index ${k} is out of bounds; array size is ${arr.items.length}`);
    }
    grow(arr, rt, 1).splice(k, 0, a[2]);
    return NA;
  }),
  remove: fn(['id', 'index'], (a) => {
    const arr = asArray(a[0]);
    return arr.mutate().splice(at(arr, a[1]), 1)[0];
  }),
  clear: fn(['id'], (a) => {
    asArray(a[0]).mutate().length = 0;
    return NA;
  }),
  fill: fn(['id', 'value', 'index_from', 'index_to'], (a) => {
    const arr = asArray(a[0]);
    arr.mutate().fill(a[1], a[2] === undefined ? 0 : num(a[2]), a[3] === undefined ? undefined : num(a[3]));
    return NA;
  }, { required: 2 }),
  first: fn(['id'], (a) => {
    const arr = asArray(a[0]);
    return arr.items[at(arr, 0)];
  }),
  last: fn(['id'], (a) => {
    const arr = asArray(a[0]);
    return arr.items[at(arr, -1)];
  }),
  includes: fn(['id', 'value'], (a) => asArray(a[0]).items.includes(a[1])),
  // On an array sorted ascending: where the value is (or -1), and the last index at or below / first at or above it.
  binary_search: fn(['id', 'val'], (a) => {
    const xs = asArray(a[0]).items as number[];
    const at = lowerBound(xs, num(a[1]));
    return xs[at] === num(a[1]) ? at : -1;
  }),
  binary_search_leftmost: fn(['id', 'val'], (a) => {
    const xs = asArray(a[0]).items as number[];
    const v = num(a[1]);
    const at = lowerBound(xs, v);
    return xs[at] === v ? at : at - 1;
  }),
  binary_search_rightmost: fn(['id', 'val'], (a) => {
    const xs = asArray(a[0]).items as number[];
    const v = num(a[1]);
    const at = lowerBound(xs, v);
    if (xs[at] !== v) {
      return at;
    }
    let k = at;
    while (xs[k + 1] === v) {
      k++;
    }
    return k;
  }),
  indexof: fn(['id', 'value'], (a) => asArray(a[0]).items.indexOf(a[1])),
  lastindexof: fn(['id', 'value'], (a) => asArray(a[0]).items.lastIndexOf(a[1])),
  copy: fn(['id'], (a, rt) => {
    const items = asArray(a[0]).items;
    room(rt, 0, items.length);
    return new PineArray(rt, items.slice());
  }),
  slice: fn(['id', 'index_from', 'index_to'], (a, rt) => new PineArray(rt, asArray(a[0]).items.slice(num(a[1]), num(a[2]))), {
    }),
  concat: fn(['id1', 'id2'], (a, rt) => {
    const items = asArray(a[1]).items;
    grow(asArray(a[0]), rt, items.length).push(...items);
    return a[0];
  }),
  reverse: fn(['id'], (a) => {
    asArray(a[0]).mutate().reverse();
    return NA;
  }),
  sort: fn(['id', 'order'], (a) => {
    const dir = a[1] === 'order.descending' ? -1 : 1;
    asArray(a[0])
      .mutate()
      .sort((x, y) => (typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : num(x) - num(y)) * dir);
    return NA;
  }, { required: 1 }),
  sort_indices: fn(['id', 'order'], (a, rt) => {
    const dir = a[1] === 'order.descending' ? -1 : 1;
    const items = asArray(a[0]).items;
    return new PineArray(rt, items.map((_, k) => k).sort((x, y) => (num(items[x]) - num(items[y])) * dir));
  }, { required: 1 }),
  join: fn(['id', 'separator'], (a) => asArray(a[0]).items.map((v) => toText(v)).join(a[1] === undefined ? '' : String(a[1])), {
    required: 1,
  }),
  sum: fn(['id'], (a) => total(asArray(a[0])).sum),
  avg: fn(['id'], (a) => {
    const { sum, count } = total(asArray(a[0]));
    return count ? sum / count : NA;
  }),
  min: fn(['id', 'nth'], (a) => ranked(asArray(a[0]), a[1], 1), { required: 1 }),
  max: fn(['id', 'nth'], (a) => ranked(asArray(a[0]), a[1], -1), { required: 1 }),
  range: fn(['id'], (a) => {
    const xs = numbers(asArray(a[0]));
    return xs.length ? Math.max(...xs) - Math.min(...xs) : NA;
  }),
  median: fn(['id'], (a) => median(numbers(asArray(a[0])))),
  percentile_linear_interpolation: fn(['id', 'percentage'], (a) => linearPercentile(asArray(a[0]), num(a[1]))),
  percentile_nearest_rank: fn(['id', 'percentage'], (a) => nearestRankPercentile(asArray(a[0]), num(a[1]))),
  variance: fn(['id', 'biased'], (a) => stats(numbers(asArray(a[0])), a[1] !== false).variance, { required: 1 }),
  stdev: fn(['id', 'biased'], (a) => Math.sqrt(stats(numbers(asArray(a[0])), a[1] !== false).variance), { required: 1 }),
  abs: fn(['id'], (a, rt) => new PineArray(rt, asArray(a[0]).items.map((v) => Math.abs(num(v))))),
};

const color1 = (f: (c: [number, number, number, number]) => number) =>
  fn(['color'], (a) => {
    const c = parseColor(a[0]);
    return c ? f(c) : NA;
  });

const COLOR: Record<string, Builtin> = {
  new: fn(['color', 'transp'], (a) => withTransparency(a[0], num(a[1]))),
  rgb: fn(['red', 'green', 'blue', 'transp'], (a) => rgba(num(a[0]), num(a[1]), num(a[2]), alphaOf(a[3] === undefined ? 0 : num(a[3]))), {
    required: 3,
  }),
  r: color1((c) => c[0]),
  g: color1((c) => c[1]),
  b: color1((c) => c[2]),
  t: color1((c) => Math.round((100 * (255 - c[3])) / 255)),
  from_gradient: fn(['value', 'bottom_value', 'top_value', 'bottom_color', 'top_color'], (a) =>
    gradient(num(a[0]), num(a[1]), num(a[2]), a[3], a[4])),
};

function format(template: string, args: unknown[]) {
  return template.replace(/\{(\d+)(?:,\s*number,\s*([^}]*))?(?:,\s*(number|percent|integer|currency))?\}/g, (_, k, pattern, kind) => {
    const v = args[Number(k)];
    if (pattern) {
      return typeof v === 'number' ? formatNumber(v, pattern) : toText(v);
    }
    if (kind === 'integer') {
      return typeof v === 'number' ? String(Math.round(v)) : toText(v);
    }
    if (kind === 'percent') {
      return typeof v === 'number' ? `${formatNumber(v * 100, '#.##')}%` : toText(v);
    }
    return toText(v);
  });
}

const str1 = (f: (s: string) => unknown) =>
  fn(['source'], (a) => (typeof a[0] === 'string' ? f(a[0]) : NA));

const STR: Record<string, Builtin> = {
  tostring: fn(
    ['value', 'format'],
    (a) => {
      const format = typeof a[1] === 'string' ? a[1].replace(/^format\./, '') : undefined;
      return a[0] instanceof PineArray ? `[${a[0].items.map((v) => toText(v, format)).join(', ')}]` : toText(a[0], format);
    },
    { required: 1 },
  ),
  format: { params: ['formatString', 'arg0'], variadic: true, required: 1, pure: (a) => format(String(a[0]), a.slice(1)) },
  format_time: fn(
    ['time', 'format', 'timezone'],
    (a, rt) =>
      isNa(a[0]) ? NA : formatTime(num(a[0]), typeof a[1] === 'string' ? a[1] : "yyyy-MM-dd'T'HH:mm:ssZ", zoneArg(rt, a[2])),
    { required: 1 },
  ),
  length: str1((s) => s.length),
  upper: str1((s) => s.toUpperCase()),
  lower: str1((s) => s.toLowerCase()),
  trim: str1((s) => s.trim()),
  tonumber: str1((s) => (s.trim() === '' || Number.isNaN(Number(s)) ? NA : Number(s))),
  contains: fn(['source', 'str'], (a) => String(a[0]).includes(String(a[1]))),
  startswith: fn(['source', 'str'], (a) => String(a[0]).startsWith(String(a[1]))),
  endswith: fn(['source', 'str'], (a) => String(a[0]).endsWith(String(a[1]))),
  pos: fn(['source', 'str'], (a) => {
    const k = String(a[0]).indexOf(String(a[1]));
    return k < 0 ? NA : k;
  }),
  substring: fn(['source', 'begin_pos', 'end_pos'], (a) => String(a[0]).substring(num(a[1]), a[2] === undefined ? undefined : num(a[2])), {
    required: 2,
  }),
  replace_all: fn(['source', 'target', 'replacement'], (a) => String(a[0]).split(String(a[1])).join(String(a[2]))),
  replace: fn(['source', 'target', 'replacement', 'occurrence'], (a) => {
    const s = String(a[0]);
    const target = String(a[1]);
    let k = -1;
    for (let n = a[3] === undefined ? 0 : num(a[3]); n >= 0; n--) {
      k = s.indexOf(target, k + 1);
      if (k < 0) {
        return s;
      }
    }
    return s.slice(0, k) + String(a[2]) + s.slice(k + target.length);
  }, { required: 3 }),
  repeat: fn(['source', 'repeat', 'separator'], (a) =>
    new Array<string>(Math.max(0, num(a[1]))).fill(String(a[0])).join(a[2] === undefined ? '' : String(a[2])),
  { required: 2 }),
  split: fn(['string', 'separator'], (a, rt) => new PineArray(rt, String(a[0]).split(String(a[1])))),
};

const zoneArg = (rt: Runtime, zone: unknown) => (typeof zone === 'string' && zone !== '' ? zone : exchangeZone(rt));

const local = (rt: Runtime, t: unknown, zone: unknown) => wallClock(t === undefined ? rt.bar.time : num(t), zoneArg(rt, zone));

const datePart = (f: (d: Date) => number) =>
  fn(['time', 'timezone'], (a, rt) => (isNa(a[0]) && a[0] !== undefined ? NA : f(local(rt, a[0], a[1]))), { required: 0 });

// The bar's time, or na when a session is given and the bar opens outside it, or before the first bar. Bars back count
// in chart bars of equal length, which is exact around the clock and, at a market's overnight gap, still lands outside
// the session as the real previous bar does. A timeframe longer than the chart's gives that bar's time instead: when
// its first chart bar opened, since only the bars show when a market's sessions begin.
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SESSION_BUCKETS = 1_000_000;

const intraday = (tf: Timeframe) => tf.unit === 'S' || tf.unit === 'm';

const newSession = () => ({ day: NaN, sessionStart: 0 });

// When the bar's session opened. Stored only for a closed bar, so a preview changes nothing.
function sessionOpen(s: ReturnType<typeof newSession>, rt: Runtime) {
  const day = rt.ctx.sessionOf(rt.bar.time);
  if (day === s.day) {
    return s.sessionStart;
  }
  if (rt.commit) {
    s.day = day;
    s.sessionStart = rt.bar.time;
  }
  return rt.bar.time;
}

// Bars inside a day count from its session's open, so an hour on stocks runs 9:30 to 10:30.
function frameBucket(frame: Timeframe, time: number, rt: Runtime, open?: number) {
  if (!intraday(frame) || open === undefined) {
    return bucketOf(frame, time, rt.ctx);
  }
  return rt.ctx.sessionOf(open) * SESSION_BUCKETS + Math.floor((time - open) / frame.ms);
}

const sessionTime = (end: boolean) =>
  site(
    ['timeframe', 'session', 'timezone', 'bars_back', 'timeframe_bars_back'],
    () => ({ opens: new Map<number, number>(), bucket: NaN, last: NaN, shortBy: NaN, ...newSession() }),
    (a, rt, s) => {
      const back = a[3] === undefined || isNa(a[3]) ? 0 : Math.trunc(num(a[3]));
      if (back > rt.barIndex) {
        return NA;
      }
      const time = rt.bar.time - back * rt.ctx.intervalMs;
      const session = a[1];
      if (typeof session === 'string' && session !== '' && !inSession(time, session, zoneArg(rt, a[2]))) {
        return NA;
      }
      const frame = typeof a[0] === 'string' && a[0] !== '' ? parseTimeframe(a[0]) : null;
      if (frame && frame.ms > rt.ctx.intervalMs) {
        const bucket = frameBucket(frame, time, rt, back === 0 ? sessionOpen(s, rt) : undefined);
        if (rt.commit && !s.opens.has(bucket)) {
          s.opens.set(bucket, time);
        }
        const open = s.opens.get(bucket) ?? time;
        if (rt.commit && back === 0) {
          // How long before the bar's calendar end the market stopped last time, which is the session's own close.
          if (bucket !== s.bucket && !Number.isNaN(s.bucket) && !intraday(frame)) {
            // Months end on any weekday, so only the time of day carries over. A half day or a holiday isn't the norm.
            const gap = bucketStart(frame, s.bucket + 1) - s.last;
            const short = frame.unit === 'M' ? gap % DAY : gap;
            if (Number.isNaN(s.shortBy) || Math.abs(short - s.shortBy) <= HOUR) {
              s.shortBy = short;
            }
          }
          s.bucket = bucket;
          s.last = time + rt.ctx.intervalMs;
        }
        if (!end) {
          return open;
        }
        return intraday(frame) ? open + frame.ms : bucketStart(frame, bucket + 1) - (s.shortBy || 0);
      }
      return time + (end ? rt.ctx.intervalMs : 0);
    },
    { required: 0 },
  );

const DATE_PARTS: Record<string, (d: Date) => number> = {
  year: (d) => d.getUTCFullYear(),
  month: (d) => d.getUTCMonth() + 1,
  dayofmonth: (d) => d.getUTCDate(),
  dayofweek: (d) => d.getUTCDay() + 1,
  hour: (d) => d.getUTCHours(),
  minute: (d) => d.getUTCMinutes(),
  second: (d) => d.getUTCSeconds(),
  weekofyear: (d) => {
    const start = Date.UTC(d.getUTCFullYear(), 0, 1);
    return Math.floor((d.getTime() - start) / 604_800_000 + new Date(start).getUTCDay() / 7) + 1;
  },
};

export const timeframePeriod = (ms: number) => {
  const m = ms / 60_000;
  if (m < 1) {
    return `${Math.round(ms / 1000)}S`;
  }
  if (m < 1440) {
    return String(Math.round(m));
  }
  if (m < 10_080) {
    return `${Math.round(m / 1440)}D`;
  }
  if (m < 40_000) {
    return `${Math.round(m / 10_080)}W`;
  }
  return `${Math.round(m / 43_200)}M`;
};

const fixnan = site(['source'], () => ({ last: NA as unknown }), (a, rt, s) => {
  if (!isNa(a[0])) {
    if (rt.commit) {
      s.last = a[0];
    }
    return a[0];
  }
  return s.last;
});

export const FUNCTIONS: Record<string, Builtin> = {
  nz: fn(['source', 'replacement'], (a) => (isNa(a[0]) ? (a[1] === undefined ? 0 : a[1]) : a[0]), { required: 1 }),
  na: fn(['x'], (a) => isNa(a[0])),
  fixnan,
  bool: fn(['x'], (a) => truthy(a[0])),
  int: fn(['x'], (a) => Math.trunc(num(a[0]))),
  float: fn(['x'], (a) => num(a[0])),
  string: fn(['x'], (a) => a[0]),
  color: fn(['x'], (a) => a[0]),
  label: fn(['x'], (a) => a[0]),
  line: fn(['x'], (a) => a[0]),
  box: fn(['x'], (a) => a[0]),
  table: fn(['x'], (a) => a[0]),
  linefill: fn(['x'], (a) => a[0]),
  polyline: fn(['x'], (a) => a[0]),
  timestamp: {
    params: ['year', 'month', 'day', 'hour', 'minute', 'second'],
    variadic: true,
    required: 1,
    // `timestamp(dateString)`, or the parts of a date on the wall clock of the zone given first or else the exchange's.
    pure: (a, rt) => {
      const xs = a.filter((v) => typeof v === 'number') as number[];
      if (xs.length === 0 && typeof a[0] === 'string') {
        return parseDate(a[0]);
      }
      const [y, mo = 1, d = 1, h = 0, mi = 0, s = 0] = xs.length > 6 ? xs.slice(-6) : xs;
      return fromWallClock(Date.UTC(y, mo - 1, d, h, mi, s), zoneArg(rt, typeof a[0] === 'string' ? a[0] : ''));
    },
  },
  time: sessionTime(false),
  time_close: sessionTime(true),
  'runtime.error': fn(['message'], (a) => fail(String(a[0]))),
  'timeframe.in_seconds': fn(
    ['timeframe'],
    (a, rt) => {
      const tf = a[0] === undefined || isNa(a[0]) || a[0] === '' ? null : parseTimeframe(toText(a[0]));
      return (tf ? tf.ms : rt.ctx.intervalMs) / 1000;
    },
    { required: 0 },
  ),
  'timeframe.from_seconds': fn(['seconds'], (a) => (isNa(a[0]) ? NA : timeframePeriod(num(a[0]) * 1000))),
  'timeframe.change': site(['timeframe'], () => ({ key: NaN, ...newSession() }), (a, rt, s) => {
    const frame = typeof a[0] === 'string' && a[0] !== '' ? parseTimeframe(a[0]) : null;
    const k = frame ? frameBucket(frame, rt.bar.time, rt, sessionOpen(s, rt)) : rt.barIndex;
    const changed = k !== s.key;
    if (rt.commit) {
      s.key = k;
    }
    return changed;
  }),
};

for (const [name, f] of Object.entries(DATE_PARTS)) {
  FUNCTIONS[name] = datePart(f);
}
for (const [ns, table] of [
  ['math', MATH],
  ['array', ARRAY],
  ['map', MAP],
  ['matrix', MATRIX],
  ['color', COLOR],
  ['str', STR],
  ['ta', TA],
  ['line', LINE],
  ['label', LABEL],
  ['box', BOX],
  ['table', TABLE],
  ['chart.point', CHART_POINT],
  ['strategy', STRATEGY],
] as const) {
  for (const [name, f] of Object.entries(table)) {
    FUNCTIONS[`${ns}.${name}`] = f;
  }
}

const constant = (value: unknown): BuiltinValue => ({ value });
const series = (get: (rt: Runtime) => unknown): BuiltinValue => ({ get });

// US stocks trade pre-market, regular and after-hours sessions, in minutes after midnight in New York; the other
// markets tickr charts trade around the clock. Bars of a day or longer each hold a whole session.
const PRE_MARKET = 4 * 60;
const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
const POST_MARKET = 20 * 60;

type SessionPart = 'pre' | 'market' | 'post' | 'closed';

function sessionPart(rt: Runtime, t: number): SessionPart {
  if (rt.ctx.zone !== 'new-york' || rt.ctx.intervalMs >= 86_400_000) {
    return 'market';
  }
  const d = wallClock(t, 'America/New_York');
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (minute < PRE_MARKET || minute >= POST_MARKET) {
    return 'closed';
  }
  return minute < OPEN ? 'pre' : minute < CLOSE ? 'market' : 'post';
}

const regularOnly = (rt: Runtime, t: number) => sessionPart(rt, t) === 'market';
const charted = (rt: Runtime, t: number) =>
  rt.ctx.regularHours ? regularOnly(rt, t) : sessionPart(rt, t) !== 'closed';
const previousBar = (rt: Runtime) =>
  Number.isNaN(rt.previousTime) ? rt.bar.time - rt.ctx.intervalMs : rt.previousTime;

// Whether the bar opens a session that `within` bounds: the bar before it fell outside, or on another trading day.
function opens(rt: Runtime, within: (rt: Runtime, t: number) => boolean) {
  const t = rt.bar.time;
  const before = previousBar(rt);
  return within(rt, t) && (!within(rt, before) || rt.ctx.sessionOf(before) !== rt.ctx.sessionOf(t));
}

function closes(rt: Runtime, within: (rt: Runtime, t: number) => boolean) {
  const t = rt.bar.time;
  const next = t + rt.ctx.intervalMs;
  return within(rt, t) && (!within(rt, next) || rt.ctx.sessionOf(next) !== rt.ctx.sessionOf(t));
}
const source = (name: string): BuiltinValue => ({ source: name });

export const VALUES: Record<string, BuiltinValue> = {
  open: source('open'),
  high: source('high'),
  low: source('low'),
  close: source('close'),
  volume: source('volume'),
  hl2: source('hl2'),
  hlc3: source('hlc3'),
  ohlc4: source('ohlc4'),
  hlcc4: source('hlcc4'),
  time: source('time'),
  bar_index: source('bar_index'),
  time_close: series((rt) => rt.bar.time + rt.ctx.intervalMs),
  time_tradingday: series((rt) => rt.bar.time),
  timenow: series(() => Date.now()),
  last_bar_index: series((rt) => rt.ctx.lastBar?.index ?? rt.barIndex),
  last_bar_time: series((rt) => rt.ctx.lastBar?.time ?? rt.bar.time),
  'barstate.isfirst': series((rt) => rt.barIndex === 0),
  'barstate.islast': series((rt) => !rt.commit),
  'barstate.isconfirmed': series((rt) => rt.commit),
  'barstate.isnew': series((rt) => rt.isNewBar),
  'barstate.isrealtime': series((rt) => !rt.commit),
  'barstate.ishistory': series((rt) => rt.commit),
  'barstate.islastconfirmedhistory': constant(false),
  'session.regular': constant('regular'),
  'session.extended': constant('extended'),
  'session.ismarket': series((rt) => sessionPart(rt, rt.bar.time) === 'market'),
  'session.ispremarket': series((rt) => sessionPart(rt, rt.bar.time) === 'pre'),
  'session.ispostmarket': series((rt) => sessionPart(rt, rt.bar.time) === 'post'),
  'session.isfirstbar': series((rt) => opens(rt, charted)),
  'session.isfirstbar_regular': series((rt) => opens(rt, regularOnly)),
  'session.islastbar': series((rt) => closes(rt, charted)),
  'session.islastbar_regular': series((rt) => closes(rt, regularOnly)),
  'syminfo.mintick': series((rt) => (Number.isFinite(rt.mintick) ? rt.mintick : MINTICK)),
  'syminfo.pointvalue': constant(1),
  'syminfo.ticker': constant(''),
  'syminfo.tickerid': constant(''),
  'syminfo.prefix': constant(''),
  'syminfo.description': constant(''),
  'syminfo.currency': constant(''),
  'syminfo.basecurrency': constant(''),
  'syminfo.timezone': series(exchangeZone),
  'syminfo.session': constant('regular'),
  'syminfo.type': constant(''),
  'syminfo.root': constant(''),
  'syminfo.volumetype': constant('base'),
  'timeframe.period': series((rt) => timeframePeriod(rt.ctx.intervalMs)),
  'timeframe.main_period': series((rt) => timeframePeriod(rt.ctx.intervalMs)),
  'timeframe.multiplier': series((rt) => Number.parseInt(timeframePeriod(rt.ctx.intervalMs), 10) || 1),
  'timeframe.isintraday': series((rt) => rt.ctx.intervalMs < 86_400_000),
  'timeframe.isseconds': series((rt) => rt.ctx.intervalMs < 60_000),
  'timeframe.isminutes': series((rt) => rt.ctx.intervalMs >= 60_000 && rt.ctx.intervalMs < 86_400_000),
  'timeframe.isdaily': series((rt) => rt.ctx.intervalMs >= 86_400_000 && rt.ctx.intervalMs < 604_800_000),
  'timeframe.isweekly': series((rt) => rt.ctx.intervalMs >= 604_800_000 && rt.ctx.intervalMs < 2_419_200_000),
  'timeframe.ismonthly': series((rt) => rt.ctx.intervalMs >= 2_419_200_000),
  'timeframe.isdwm': series((rt) => rt.ctx.intervalMs >= 86_400_000),
  'timeframe.isticks': constant(false),
  'math.pi': constant(Math.PI),
  'math.e': constant(Math.E),
  'math.phi': constant((1 + Math.sqrt(5)) / 2),
  'math.rphi': constant((Math.sqrt(5) - 1) / 2),
  'chart.bg_color': constant('#00000000'),
  'chart.fg_color': constant('#c3c9d4'),
  'chart.is_standard': constant(true),
  'chart.is_heikinashi': constant(false),
  'order.ascending': constant('order.ascending'),
  'order.descending': constant('order.descending'),
  'dayofweek.sunday': constant(1),
  'dayofweek.monday': constant(2),
  'dayofweek.tuesday': constant(3),
  'dayofweek.wednesday': constant(4),
  'dayofweek.thursday': constant(5),
  'dayofweek.friday': constant(6),
  'dayofweek.saturday': constant(7),
};

for (const [name, hex] of Object.entries(PALETTE)) {
  VALUES[`color.${name}`] = constant(hex);
}
for (const [name, f] of Object.entries(DATE_PARTS)) {
  VALUES[name] = series((rt) => f(wallClock(rt.bar.time, exchangeZone(rt))));
}
for (const [name, v] of Object.entries(TA_VALUES)) {
  VALUES[`ta.${name}`] = v;
}
for (const [name, v] of Object.entries(STRATEGY_VALUES)) {
  VALUES[`strategy.${name}`] = v;
}

// Constants of namespaces that only steer styling or drawings; their exact values never affect the numbers.
export const STYLE_NAMESPACES = new Set([
  'plot',
  'hline',
  'shape',
  'location',
  'size',
  'display',
  'format',
  'line',
  'label',
  'box',
  'table',
  'text',
  'extend',
  'xloc',
  'yloc',
  'position',
  'font',
  'scale',
  'currency',
  'alert',
  'barmerge',
  'adjustment',
  'dividends',
  'earnings',
  'splits',
  'backadjustment',
  'settlement_as_close',
]);
