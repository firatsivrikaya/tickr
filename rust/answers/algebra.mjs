// Writes pine/tests/algebra.json: what today's matrix functions make of made-up matrices.
import { writeFileSync } from 'node:fs';
import { MATRIX } from '../../src/pine/matrix.ts';
import { PineArray, PineMatrix, Runtime } from '../../src/pine/runtime.ts';
const rt = new Runtime({ intervalMs: 60_000, sessionOf: () => 0 });
let seed = 29;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const make = (r, c, f) => new PineMatrix(rt, r, c, Array.from({ length: r * c }, (_, k) => f(Math.floor(k / c), k % c)));
const flat = (v) => (v instanceof PineMatrix ? [v.rows, v.cols, v.data] : v instanceof PineArray ? v.items : typeof v === 'number' && Number.isNaN(v) ? null : v);
const rows = [];
const ask = (what, m, ...more) => { rt.work = 0; rows.push([what, flat(m), ...more.map(flat), flat(MATRIX[what].pure([m, ...more], rt))]); };
const list = [make(1, 1, () => 4), make(3, 3, () => 1), make(2, 2, (r, c) => (r === c ? 0 : 1)), make(3, 3, (r, c) => (r === c ? 1 : 0)), make(4, 4, (r, c) => r * 4 + c)];
for (let n = 1; n <= 6; n++) for (let k = 0; k < 3; k++) list.push(make(n, n, () => Math.round((random() - 0.5) * 200) / 10));
for (const [r, c] of [[2, 3], [3, 2], [5, 3], [1, 4], [4, 1]]) list.push(make(r, c, () => Math.round(random() * 9)));
for (const m of list) {
  for (const f of ['rank', 'pinv', 'transpose', 'median', 'mode', 'is_symmetric', 'is_antisymmetric']) ask(f, m);
  ask('kron', m, make(2, 2, (r, c) => r - 2 * c));
  ask('mult', m, make(m.cols, 2, (r, c) => r + c / 2));
  if (m.rows !== m.cols) continue;
  for (const f of ['det', 'inv']) ask(f, m);
  const s = make(m.rows, m.rows, (r, c) => (Math.min(r, c) * 7 + Math.max(r, c) * 3) % 11 + (r === c ? random() : 0));
  for (const f of ['eigenvalues', 'eigenvectors', 'is_symmetric']) ask(f, s);
}
writeFileSync('rust/pine/tests/algebra.json', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
console.log(rows.length, 'matrix answers');
