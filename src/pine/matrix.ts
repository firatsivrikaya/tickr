import { fn, type Builtin } from './builtins.ts';
import { PineArray, PineMatrix, PineRuntimeError, room, type Runtime } from './runtime.ts';
import { NA, isNa, num } from './values.ts';

const fail = (message: string): never => {
  throw new PineRuntimeError(message, { line: 0, column: 0 });
};

const asMatrix = (v: unknown): PineMatrix => (v instanceof PineMatrix ? v : fail('Matrix is na or not a matrix'));

const index = (k: unknown, size: number, what: string) => {
  const i = Math.trunc(num(k));
  if (!(i >= 0 && i < size)) {
    fail(`The ${what} index ${num(k)} is out of bounds; the matrix has ${size} ${what}s`);
  }
  return i;
};

// A range end that defaults to the whole size, as matrix.fill() and submatrix() take them.
const bound = (k: unknown, size: number) => (k === undefined || isNa(k) ? size : Math.max(0, Math.min(size, Math.trunc(num(k)))));

function create(rt: Runtime, rows: number, cols: number, data: unknown[]) {
  room(rt, 0, data.length);
  return new PineMatrix(rt, rows, cols, data);
}

const numeric = (m: PineMatrix) => m.data.map(num);
const fromNumbers = (rt: Runtime, rows: number, cols: number, xs: number[]) => create(rt, rows, cols, xs);
const at = (m: PineMatrix, r: number, c: number) => num(m.data[r * m.cols + c]);

function rowOf(m: PineMatrix, r: number) {
  return m.data.slice(r * m.cols, (r + 1) * m.cols);
}

function colOf(m: PineMatrix, c: number) {
  const out: unknown[] = [];
  for (let r = 0; r < m.rows; r++) {
    out.push(m.data[r * m.cols + c]);
  }
  return out;
}

function sameShape(a: PineMatrix, b: PineMatrix) {
  if (a.rows !== b.rows || a.cols !== b.cols) {
    fail('The matrices must have the same number of rows and columns');
  }
}

function square(m: PineMatrix) {
  if (m.rows !== m.cols) {
    fail('The matrix must be square');
  }
  return m.rows;
}

function product(rt: Runtime, a: PineMatrix, b: PineMatrix) {
  if (a.cols !== b.rows) {
    fail('The first matrix must have as many columns as the second has rows');
  }
  const out = new Array<number>(a.rows * b.cols).fill(0);
  for (let r = 0; r < a.rows; r++) {
    for (let k = 0; k < a.cols; k++) {
      const x = at(a, r, k);
      for (let c = 0; c < b.cols; c++) {
        out[r * b.cols + c] += x * at(b, k, c);
      }
    }
  }
  return fromNumbers(rt, a.rows, b.cols, out);
}

function transposed(rt: Runtime, m: PineMatrix) {
  const out: unknown[] = [];
  for (let c = 0; c < m.cols; c++) {
    out.push(...colOf(m, c));
  }
  return create(rt, m.cols, m.rows, out);
}

const identity = (rt: Runtime, n: number) => fromNumbers(rt, n, n, Array.from({ length: n * n }, (_, k) => (k % (n + 1) === 0 ? 1 : 0)));

// Gaussian elimination with partial pivoting on a copy: the determinant, and the rank to a tolerance.
function eliminate(m: PineMatrix) {
  const [rows, cols] = [m.rows, m.cols];
  const a = numeric(m);
  let det = 1;
  let rank = 0;
  for (let c = 0; c < cols && rank < rows; c++) {
    let pivot = rank;
    for (let r = rank + 1; r < rows; r++) {
      if (Math.abs(a[r * cols + c]) > Math.abs(a[pivot * cols + c])) {
        pivot = r;
      }
    }
    if (Math.abs(a[pivot * cols + c]) < 1e-12) {
      det = 0;
      continue;
    }
    if (pivot !== rank) {
      for (let k = 0; k < cols; k++) {
        [a[pivot * cols + k], a[rank * cols + k]] = [a[rank * cols + k], a[pivot * cols + k]];
      }
      det = -det;
    }
    const p = a[rank * cols + c];
    det *= p;
    for (let r = rank + 1; r < rows; r++) {
      const f = a[r * cols + c] / p;
      for (let k = c; k < cols; k++) {
        a[r * cols + k] -= f * a[rank * cols + k];
      }
    }
    rank++;
  }
  return { det: rank === rows && rows === cols ? det : 0, rank };
}

// Gauss-Jordan inversion; na for a singular matrix.
function inverse(rt: Runtime, m: PineMatrix): PineMatrix | typeof NA {
  const n = square(m);
  const a = numeric(m);
  const inv = numeric(identity(rt, n));
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) {
      if (Math.abs(a[r * n + c]) > Math.abs(a[pivot * n + c])) {
        pivot = r;
      }
    }
    if (Math.abs(a[pivot * n + c]) < 1e-12) {
      return NA;
    }
    for (let k = 0; k < n; k++) {
      [a[pivot * n + k], a[c * n + k]] = [a[c * n + k], a[pivot * n + k]];
      [inv[pivot * n + k], inv[c * n + k]] = [inv[c * n + k], inv[pivot * n + k]];
    }
    const p = a[c * n + c];
    for (let k = 0; k < n; k++) {
      a[c * n + k] /= p;
      inv[c * n + k] /= p;
    }
    for (let r = 0; r < n; r++) {
      const f = a[r * n + c];
      if (r === c || f === 0) {
        continue;
      }
      for (let k = 0; k < n; k++) {
        a[r * n + k] -= f * a[c * n + k];
        inv[r * n + k] -= f * inv[c * n + k];
      }
    }
  }
  return fromNumbers(rt, n, n, inv);
}

// The Moore-Penrose inverse of a matrix of full rank, through the normal equations.
function pseudoInverse(rt: Runtime, m: PineMatrix) {
  const t = transposed(rt, m);
  if (m.rows >= m.cols) {
    const inv = inverse(rt, product(rt, t, m));
    return inv instanceof PineMatrix ? product(rt, inv, t) : NA;
  }
  const inv = inverse(rt, product(rt, m, t));
  return inv instanceof PineMatrix ? product(rt, t, inv) : NA;
}

// Eigenvalues and eigenvectors of a symmetric matrix by Jacobi rotations, largest value first.
function symmetricEigen(m: PineMatrix) {
  const n = square(m);
  if (!isSymmetric(m)) {
    fail('Eigenvalues and eigenvectors are only supported for symmetric matrices');
  }
  const a = numeric(m);
  const v = Array.from({ length: n * n }, (_, k): number => (k % (n + 1) === 0 ? 1 : 0));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        off += a[p * n + q] ** 2;
      }
    }
    if (off < 1e-22) {
      break;
    }
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        if (Math.abs(apq) < 1e-300) {
          continue;
        }
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const [akp, akq] = [a[k * n + p], a[k * n + q]];
          a[k * n + p] = c * akp - s * akq;
          a[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const [apk, aqk] = [a[p * n + k], a[q * n + k]];
          a[p * n + k] = c * apk - s * aqk;
          a[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const [vkp, vkq] = [v[k * n + p], v[k * n + q]];
          v[k * n + p] = c * vkp - s * vkq;
          v[k * n + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, k) => k).sort((x, y) => a[y * n + y] - a[x * n + x]);
  return {
    values: order.map((k) => a[k * n + k]),
    vectors: Array.from({ length: n * n }, (_, k) => v[Math.floor(k / n) * n + order[k % n]]),
  };
}

function isSymmetric(m: PineMatrix, sign = 1) {
  if (m.rows !== m.cols) {
    return false;
  }
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      if (at(m, r, c) !== sign * at(m, c, r)) {
        return false;
      }
    }
  }
  return true;
}

// Whether every element where `where(row, column)` holds is zero.
function zeroWhere(m: PineMatrix, where: (r: number, c: number) => boolean) {
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      if (where(r, c) && at(m, r, c) !== 0) {
        return false;
      }
    }
  }
  return true;
}

function elementwise(rt: Runtime, a: unknown, b: unknown, op: (x: number, y: number) => number) {
  const m = asMatrix(a);
  if (b instanceof PineMatrix) {
    sameShape(m, b);
    return fromNumbers(rt, m.rows, m.cols, m.data.map((x, k) => op(num(x), num(b.data[k]))));
  }
  const y = num(b);
  return fromNumbers(rt, m.rows, m.cols, m.data.map((x) => op(num(x), y)));
}

const finite = (m: PineMatrix) => numeric(m).filter((x) => !Number.isNaN(x));

function median(xs: number[]) {
  if (xs.length === 0) {
    return NA;
  }
  const s = xs.slice().sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// The most frequent value, the smallest of those tied.
function mode(xs: number[]) {
  const counts = new Map<number, number>();
  let best = NA;
  let most = 0;
  for (const x of xs) {
    const n = (counts.get(x) ?? 0) + 1;
    counts.set(x, n);
    if (n > most || (n === most && x < best)) {
      [best, most] = [x, n];
    }
  }
  return best;
}

function insert(m: PineMatrix, items: unknown[] | null, at: number, rows: boolean, rt: Runtime) {
  const empty = m.rows === 0 && m.cols === 0;
  const length = rows ? m.cols : m.rows;
  if (items && !empty && items.length !== length) {
    fail(`The array size must match the number of ${rows ? 'columns' : 'rows'} (${length})`);
  }
  const line = items ?? new Array<unknown>(length).fill(NA);
  room(rt, m.data.length, line.length);
  m.mutate();
  if (empty) {
    [m.rows, m.cols, m.data] = rows ? [1, line.length, line.slice()] : [line.length, 1, line.slice()];
    return;
  }
  if (rows) {
    m.data.splice(at * m.cols, 0, ...line);
    m.rows++;
    return;
  }
  const out: unknown[] = [];
  for (let r = 0; r < m.rows; r++) {
    out.push(...m.data.slice(r * m.cols, r * m.cols + at), line[r], ...m.data.slice(r * m.cols + at, (r + 1) * m.cols));
  }
  [m.data, m.cols] = [out, m.cols + 1];
}

function remove(m: PineMatrix, at: number, rows: boolean, rt: Runtime) {
  const removed = rows ? rowOf(m, at) : colOf(m, at);
  m.mutate();
  if (rows) {
    m.data.splice(at * m.cols, m.cols);
    m.rows--;
  } else {
    m.data = m.data.filter((_, k) => k % m.cols !== at);
    m.cols--;
  }
  if (m.rows === 0 || m.cols === 0) {
    [m.rows, m.cols, m.data] = [0, 0, []];
  }
  return new PineArray(rt, removed);
}

const asItems = (v: unknown) => (v === undefined || isNa(v) ? null : v instanceof PineArray ? v.items : fail('Expected an array'));

export const MATRIX: Record<string, Builtin> = {
  new: fn(['rows', 'columns', 'initial_value'], (a, rt) => {
    const rows = a[0] === undefined ? 0 : Math.max(0, Math.trunc(num(a[0])) || 0);
    const cols = a[1] === undefined ? 0 : Math.max(0, Math.trunc(num(a[1])) || 0);
    return create(rt, rows, cols, new Array<unknown>(rows * cols).fill(a[2] === undefined ? NA : a[2]));
  }, { required: 0 }),
  get: fn(['id', 'row', 'column'], (a) => {
    const m = asMatrix(a[0]);
    return m.data[index(a[1], m.rows, 'row') * m.cols + index(a[2], m.cols, 'column')];
  }),
  set: fn(['id', 'row', 'column', 'value'], (a) => {
    const m = asMatrix(a[0]);
    const k = index(a[1], m.rows, 'row') * m.cols + index(a[2], m.cols, 'column');
    m.mutate()[k] = a[3];
    return NA;
  }),
  rows: fn(['id'], (a) => asMatrix(a[0]).rows),
  columns: fn(['id'], (a) => asMatrix(a[0]).cols),
  elements_count: fn(['id'], (a) => asMatrix(a[0]).data.length),
  row: fn(['id', 'row'], (a, rt) => {
    const m = asMatrix(a[0]);
    return new PineArray(rt, rowOf(m, index(a[1], m.rows, 'row')));
  }),
  col: fn(['id', 'column'], (a, rt) => {
    const m = asMatrix(a[0]);
    return new PineArray(rt, colOf(m, index(a[1], m.cols, 'column')));
  }),
  add_row: fn(['id', 'row', 'array_id'], (a, rt) => {
    const m = asMatrix(a[0]);
    const at = a[1] === undefined ? m.rows : index(a[1], m.rows + 1, 'row');
    insert(m, asItems(a[2]), at, true, rt);
    return NA;
  }, { required: 1 }),
  add_col: fn(['id', 'column', 'array_id'], (a, rt) => {
    const m = asMatrix(a[0]);
    const at = a[1] === undefined ? m.cols : index(a[1], m.cols + 1, 'column');
    insert(m, asItems(a[2]), at, false, rt);
    return NA;
  }, { required: 1 }),
  remove_row: fn(['id', 'row'], (a, rt) => {
    const m = asMatrix(a[0]);
    return remove(m, a[1] === undefined ? index(m.rows - 1, m.rows, 'row') : index(a[1], m.rows, 'row'), true, rt);
  }, { required: 1 }),
  remove_col: fn(['id', 'column'], (a, rt) => {
    const m = asMatrix(a[0]);
    return remove(m, a[1] === undefined ? index(m.cols - 1, m.cols, 'column') : index(a[1], m.cols, 'column'), false, rt);
  }, { required: 1 }),
  swap_rows: fn(['id', 'row1', 'row2'], (a) => {
    const m = asMatrix(a[0]);
    const [r1, r2] = [index(a[1], m.rows, 'row'), index(a[2], m.rows, 'row')];
    const d = m.mutate();
    for (let c = 0; c < m.cols; c++) {
      [d[r1 * m.cols + c], d[r2 * m.cols + c]] = [d[r2 * m.cols + c], d[r1 * m.cols + c]];
    }
    return NA;
  }),
  swap_columns: fn(['id', 'column1', 'column2'], (a) => {
    const m = asMatrix(a[0]);
    const [c1, c2] = [index(a[1], m.cols, 'column'), index(a[2], m.cols, 'column')];
    const d = m.mutate();
    for (let r = 0; r < m.rows; r++) {
      [d[r * m.cols + c1], d[r * m.cols + c2]] = [d[r * m.cols + c2], d[r * m.cols + c1]];
    }
    return NA;
  }),
  fill: fn(['id', 'value', 'from_row', 'to_row', 'from_column', 'to_column'], (a) => {
    const m = asMatrix(a[0]);
    const d = m.mutate();
    for (let r = bound(a[2] ?? 0, m.rows); r < bound(a[3], m.rows); r++) {
      for (let c = bound(a[4] ?? 0, m.cols); c < bound(a[5], m.cols); c++) {
        d[r * m.cols + c] = a[1];
      }
    }
    return NA;
  }, { required: 2 }),
  copy: fn(['id'], (a, rt) => {
    const m = asMatrix(a[0]);
    return create(rt, m.rows, m.cols, m.data.slice());
  }),
  submatrix: fn(['id', 'from_row', 'to_row', 'from_column', 'to_column'], (a, rt) => {
    const m = asMatrix(a[0]);
    const [r0, r1, c0, c1] = [bound(a[1] ?? 0, m.rows), bound(a[2], m.rows), bound(a[3] ?? 0, m.cols), bound(a[4], m.cols)];
    const out: unknown[] = [];
    for (let r = r0; r < r1; r++) {
      out.push(...m.data.slice(r * m.cols + c0, r * m.cols + c1));
    }
    return create(rt, Math.max(0, r1 - r0), Math.max(0, c1 - c0), out);
  }, { required: 1 }),
  reverse: fn(['id'], (a) => {
    asMatrix(a[0]).mutate().reverse();
    return NA;
  }),
  reshape: fn(['id', 'rows', 'columns'], (a) => {
    const m = asMatrix(a[0]);
    const [rows, cols] = [Math.trunc(num(a[1])), Math.trunc(num(a[2]))];
    if (rows * cols !== m.data.length) {
      fail(`A ${m.rows}×${m.cols} matrix can't be reshaped to ${rows}×${cols}`);
    }
    m.mutate();
    [m.rows, m.cols] = [rows, cols];
    return NA;
  }),
  concat: fn(['id1', 'id2'], (a, rt) => {
    const [m, other] = [asMatrix(a[0]), asMatrix(a[1])];
    if (m.cols !== other.cols && m.data.length > 0) {
      fail('The matrices must have the same number of columns');
    }
    room(rt, m.data.length, other.data.length);
    m.mutate().push(...other.data);
    [m.rows, m.cols] = [m.rows + other.rows, other.cols];
    return m;
  }),
  sum: fn(['id1', 'id2'], (a, rt) => elementwise(rt, a[0], a[1], (x, y) => x + y)),
  diff: fn(['id1', 'id2'], (a, rt) => elementwise(rt, a[0], a[1], (x, y) => x - y)),
  mult: fn(['id1', 'id2'], (a, rt) => {
    const m = asMatrix(a[0]);
    if (a[1] instanceof PineMatrix) {
      return product(rt, m, a[1]);
    }
    if (a[1] instanceof PineArray) {
      const v = a[1].items;
      if (v.length !== m.cols) {
        fail('The array size must match the number of columns');
      }
      return new PineArray(rt, Array.from({ length: m.rows }, (_, r) => v.reduce((s: number, x, c) => s + at(m, r, c) * num(x), 0)));
    }
    return elementwise(rt, m, a[1], (x, y) => x * y);
  }),
  pow: fn(['id', 'power'], (a, rt) => {
    const m = asMatrix(a[0]);
    let result = identity(rt, square(m));
    for (let k = Math.trunc(num(a[1])); k > 0; k--) {
      result = product(rt, result, m);
    }
    return result;
  }),
  transpose: fn(['id'], (a, rt) => transposed(rt, asMatrix(a[0]))),
  det: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    square(m);
    return eliminate(m).det;
  }),
  inv: fn(['id'], (a, rt) => inverse(rt, asMatrix(a[0]))),
  pinv: fn(['id'], (a, rt) => pseudoInverse(rt, asMatrix(a[0]))),
  rank: fn(['id'], (a) => eliminate(asMatrix(a[0])).rank),
  trace: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    let t = 0;
    for (let k = 0; k < square(m); k++) {
      t += at(m, k, k);
    }
    return t;
  }),
  eigenvalues: fn(['id'], (a, rt) => new PineArray(rt, symmetricEigen(asMatrix(a[0])).values)),
  eigenvectors: fn(['id'], (a, rt) => {
    const m = asMatrix(a[0]);
    return fromNumbers(rt, m.rows, m.cols, symmetricEigen(m).vectors);
  }),
  kron: fn(['id1', 'id2'], (a, rt) => {
    const [x, y] = [asMatrix(a[0]), asMatrix(a[1])];
    const cols = x.cols * y.cols;
    const out = new Array<number>(x.rows * y.rows * cols);
    for (let r = 0; r < x.rows * y.rows; r++) {
      for (let c = 0; c < cols; c++) {
        out[r * cols + c] = at(x, Math.floor(r / y.rows), Math.floor(c / y.cols)) * at(y, r % y.rows, c % y.cols);
      }
    }
    return fromNumbers(rt, x.rows * y.rows, cols, out);
  }),
  avg: fn(['id'], (a) => {
    const xs = finite(asMatrix(a[0]));
    return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NA;
  }),
  min: fn(['id'], (a) => {
    const xs = finite(asMatrix(a[0]));
    return xs.length ? Math.min(...xs) : NA;
  }),
  max: fn(['id'], (a) => {
    const xs = finite(asMatrix(a[0]));
    return xs.length ? Math.max(...xs) : NA;
  }),
  median: fn(['id'], (a) => median(finite(asMatrix(a[0])))),
  mode: fn(['id'], (a) => mode(finite(asMatrix(a[0])))),
  // Sorts the rows by one column's values.
  sort: fn(['id', 'column', 'order'], (a) => {
    const m = asMatrix(a[0]);
    const c = a[1] === undefined ? 0 : index(a[1], m.cols, 'column');
    const dir = a[2] === 'order.descending' ? -1 : 1;
    const rows = Array.from({ length: m.rows }, (_, r) => rowOf(m, r)).sort((x, y) => (num(x[c]) - num(y[c])) * dir);
    m.mutate();
    m.data = rows.flat();
    return NA;
  }, { required: 1 }),
  is_square: fn(['id'], (a) => asMatrix(a[0]).rows === asMatrix(a[0]).cols),
  is_zero: fn(['id'], (a) => zeroWhere(asMatrix(a[0]), () => true)),
  is_binary: fn(['id'], (a) => numeric(asMatrix(a[0])).every((x) => x === 0 || x === 1)),
  is_symmetric: fn(['id'], (a) => isSymmetric(asMatrix(a[0]))),
  is_antisymmetric: fn(['id'], (a) => isSymmetric(asMatrix(a[0]), -1)),
  is_diagonal: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    return m.rows === m.cols && zeroWhere(m, (r, c) => r !== c);
  }),
  is_antidiagonal: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    return m.rows === m.cols && zeroWhere(m, (r, c) => r + c !== m.cols - 1);
  }),
  is_identity: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    return m.rows === m.cols && zeroWhere(m, (r, c) => r !== c) && numeric(m).every((x, k) => k % (m.cols + 1) !== 0 || x === 1);
  }),
  is_triangular: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    return m.rows === m.cols && (zeroWhere(m, (r, c) => r > c) || zeroWhere(m, (r, c) => r < c));
  }),
  // Every row is non-negative and adds up to 1.
  is_stochastic: fn(['id'], (a) => {
    const m = asMatrix(a[0]);
    for (let r = 0; r < m.rows; r++) {
      const xs = rowOf(m, r).map(num);
      if (xs.some((x) => !(x >= 0)) || Math.abs(xs.reduce((s, x) => s + x, 0) - 1) > 1e-10) {
        return false;
      }
    }
    return m.rows > 0;
  }),
};
