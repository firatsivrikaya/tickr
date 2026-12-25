// Times every bundled script in today's engine and the Rust one over the same bars, the best of three each, taking turns.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bundleLibraries, compile } from '../ts/src/pine/index.ts';
import { defaultParams } from '../ts/src/indicators/registry.ts';
const [program, count = '20000'] = process.argv.slice(2), HOUR = 3_600_000;
let s = 1, price = 100;
const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
const bars = Array.from({ length: Number(count) }, (_, i) => { const open = price; price = Math.max(1, price + (rand() - 0.5) * 4); const high = Math.max(open, price) + rand() * 2, low = Math.min(open, price) - rand() * 2; return { time: i * HOUR, open, high, low, close: price, volume: 100 + rand() * 900 }; });
const library = readFileSync('ts/src/pine/bundled/library-cot.pine', 'utf8'), dir = mkdtempSync('/tmp/tickr-speed-');
const rows = [];
for (const f of readdirSync('ts/src/pine/bundled').filter((f) => f.endsWith('.pine')).sort()) {
  const text = bundleLibraries(readFileSync(`ts/src/pine/bundled/${f}`, 'utf8'), [library]), file = `${dir}/${f}`;
  writeFileSync(file, text);
  const r = compile(text), def = r.script.def('x');
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    const start = performance.now();
    const study = def.create(defaultParams(def), { intervalMs: HOUR, sessionOf: (t) => Math.floor(t / 86_400_000), lastBar: { index: bars.length - 1, time: bars.at(-1).time } });
    bars.forEach((c, i) => study.step(c, i < bars.length - 1));
    best = Math.min(best, performance.now() - start);
  }
  rows.push([f, best, Number(/ ([\d.]+)/.exec(execFileSync(program, [count, file]).toString())[1])]);
}
rows.sort((a, b) => b[2] / b[1] - a[2] / a[1]);
for (const [f, a, b] of rows) console.log(f.padEnd(34), a.toFixed(1).padStart(8), b.toFixed(1).padStart(8), `${(a / b).toFixed(2)}x`);
const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
console.log(`today ${sum(1).toFixed(0)} ms, Rust ${sum(2).toFixed(0)} ms; Rust is faster on ${rows.filter((r) => r[2] < r[1]).length} of ${rows.length}`);
