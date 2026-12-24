// Writes pine/tests/syntax.json: how today's parser reads every bundled script, copies of them broken on purpose, and small
// odd ones. A tree is kept as one hash for each statement at the top, so a difference shows where it is.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from '../../src/pine/parser.ts';
const from = 'src/pine/bundled';
const bundled = readdirSync(from).filter((f) => f.endsWith('.pine')).sort().map((f) => [f, readFileSync(`${from}/${f}`, 'utf8')]);
let seed = 5;
const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
const JUNK = ['(', ')', '"', '\n     ', ',', '§', '\t', ' = ', '[', '\n', ' ? ', ' => ', '.'];
const edits = bundled.flatMap(([f, text]) => Array.from({ length: 6 }, (_, k) => [f, [...text].slice(0, pick(text.length)).join('').length, k % 2 ? 1 + pick(6) : 0, k % 2 ? '' : JUNK[pick(JUNK.length)]]));
const small = ['a = """x "q" \n   y"""\nplot(a)', "a = 'one\n  two'\nb = 1.5e3 + .5 + 2.\nplot(b)", '/*', 'x = #12345', 'x = #1234567', 'x = #12345678', 'f(a, b = 2) =>\n    a + b\nx = f(1, b = 3)[2].y<int, a.b>(4)', 'type t\n    float a = 1\n    t[] b\nmethod m(t this) => this.a\nenum e\n    one = "1"\n    two', 'switch x\n    1 => a, b\n    => c', 'switch\n    a > 1 => x := 2, y\n    b =>\n        c', 'import a/b/1 as c\nif a\n    b\nelse if c\n    d\nelse\n    e', 'import a', 'for [i, x] in y\n    break\nwhile a\n    continue\nfor i = 1 to 5 by 2\n    i', 'a.b := 3\nvarip int z = 4\n[p, q] = f()\nx += 1, y = 2', '', 'a =', 'f(a = 1, 2)', '\tx = 1', 'a = -b + not c * d % e == f or g and h >= i', 'a = b ? c : d ? e : f', "//@version=5\r\na = 'x\\'y\\n'\r\n", 'x = "é😀" + §', 'export f(series float[] a, map<string, float> b, simple int c = 3) => a', 'array<float> a = na(b) ? na : c', 'input <= 1', 'x = 1e', 'x = 1.e5', "a = 'open", 'a = (1,\n2)', 'if a\n        b', 'a = b\n    .c', 'type x\ntype = 3\nmethod = type', '  a = 1', 'a = if b\n    1\nelse\n    2\nc = 3', 'float x = 1, int y = 2'];
const OPS = { '-': 'Minus', '+': 'Plus', not: 'Not' };
const list = (l, f = expr) => `[${l.map(f).join(' ')}]`;
const q = (s) => JSON.stringify(s);
const at = (n) => `${n.pos.line}:${n.pos.column}`;
const maybe = (e) => (e ? expr(e) : '-');
function expr(n) {
  const h = `(${n.kind} ${at(n)}`;
  switch (n.kind) {
    case 'num': return `${h} ${n.value} ${n.isInt})`;
    case 'str': return `${h} ${q(n.value)})`;
    case 'color': return `${h} ${parseInt(n.value.slice(1).padEnd(8, 'f'), 16)})`;
    case 'bool': return `${h} ${n.value})`;
    case 'na': return `${h})`;
    case 'ident': return `${h} ${n.name})`;
    case 'tuple': return `${h} ${list(n.items)})`;
    case 'member': return `${h} ${expr(n.object)} ${n.name})`;
    case 'index': return `${h} ${expr(n.object)} ${expr(n.index)})`;
    case 'call': return `${h} ${expr(n.callee)} ${list(n.args)} ${list(n.named, (a) => `${a.name} ${at(a)} ${expr(a.value)}`)} ${list(n.typeArgs ?? [], (t) => t)})`;
    case 'unary': return `${h} ${OPS[n.op]} ${expr(n.expr)})`;
    case 'binary': return `${h} ${n.op} ${expr(n.left)} ${expr(n.right)})`;
    case 'ternary': return `${h} ${expr(n.cond)} ${expr(n.then)} ${expr(n.else)})`;
    case 'if': return `${h} ${expr(n.cond)} ${list(n.then, stmt)} ${n.else ? list(n.else, stmt) : '-'})`;
    case 'for': return `${h} ${n.name} ${expr(n.from)} ${expr(n.to)} ${maybe(n.by)} ${list(n.body, stmt)})`;
    case 'forin': return `${h} ${n.index ?? '-'} ${n.item} ${expr(n.iterable)} ${list(n.body, stmt)})`;
    case 'while': return `${h} ${expr(n.cond)} ${list(n.body, stmt)})`;
    case 'switch': return `${h} ${maybe(n.subject)} ${list(n.cases, (c) => `${expr(c.match)} ${list(c.body, stmt)}`)} ${n.fallback ? list(n.fallback, stmt) : '-'})`;
  }
}
const field = (f) => `${f.name} ${at(f)} ${maybe(f.value)}`;
function stmt(n) {
  const h = `(${n.kind} ${at(n)}`;
  switch (n.kind) {
    case 'decl': return `${h} ${n.mode ?? '-'} ${n.type ?? '-'} ${n.name} ${expr(n.value)})`;
    case 'tupledecl': return `${h} ${n.names.join(',')} ${expr(n.value)})`;
    case 'assign': return `${h} ${n.name} ${n.op} ${expr(n.value)})`;
    case 'fieldassign': return `${h} ${expr(n.object)} ${n.field} ${n.op} ${expr(n.value)})`;
    case 'expr': return `${h} ${expr(n.expr)})`;
    case 'func': return `${h} ${n.name} ${!!n.method} ${list(n.params, (p) => `${p.type ?? '-'} ${p.name} ${maybe(p.fallback)}`)} ${list(n.body, stmt)})`;
    case 'type': return `${h} ${n.name} ${list(n.fields, field)})`;
    case 'enum': return `${h} ${n.name} ${list(n.members, field)})`;
    case 'import': return `${h} ${n.library} ${n.alias})`;
    default: return `${h})`;
  }
}
const hash = (text) => { let h = 0x811c9dc5; for (const b of new TextEncoder().encode(text)) h = Math.imul(h ^ b, 0x01000193); return h >>> 0; };
function read(source, whole) {
  try {
    const s = parse(source);
    return { version: s.version, comments: hash(s.comments.join('\n')), body: s.body.map((n) => (whole ? stmt(n) : hash(stmt(n)))) };
  } catch (e) {
    if (e.line === undefined) return { crash: true };
    return { error: e.message, at: [e.line, e.column] };
  }
}
const rows = [...bundled.map(([f, text]) => ({ file: f, ...read(text) })),
  ...edits.map(([f, start, cut, put]) => { const text = bundled.find((b) => b[0] === f)[1]; return { file: f, edit: [Buffer.byteLength(text.slice(0, start)), Buffer.byteLength(text.slice(start, start + cut)), put], ...read(text.slice(0, start) + put + text.slice(start + cut)) }; }),
  ...small.map((source) => ({ source, ...read(source, true) }))];
writeFileSync('rust/pine/tests/syntax.json', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
console.log(rows.length, 'scripts,', rows.filter((r) => r.error).length, 'refused,', rows.filter((r) => r.crash).length, 'crashed today');
