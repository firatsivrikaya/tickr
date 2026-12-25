// Compares the words two apps showed. See words.sh. A phrase counts as missing when some word of it is nowhere in the other.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [today, rust] = process.argv.slice(2);
const read = (dir, name) => { try { return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const parts = (words) => words.toLowerCase().replace(/[’']/g, "'").split(/[\s·,:()"“”]+/).filter((w) => /[a-z%$]/.test(w));
let missing = 0;
const base = { today: new Set(read(today, 'main.words')), rust: new Set(read(rust, 'main.words')) };
for (const name of readdirSync(today).filter((f) => f.endsWith('.words')).sort()) {
  const [a, b] = [read(today, name), read(rust, name)], of = (all) => new Set(all.flatMap(parts)), [inA, inB] = [of(a), of(b)];
  const only = (all, other, known) => [...new Set(all.filter((w) => !(name !== 'main.words' && known.has(w)) && parts(w).some((p) => !other.has(p))))];
  const [lost, added] = [only(a, inB, base.today), only(b, inA, base.rust)];
  missing += lost.length;
  if (lost.length || added.length) console.log(`== ${name.replace('.words', '')}\n  only today: ${lost.join(' | ')}\n  only Rust:  ${added.join(' | ')}`);
}
console.log(`${missing} phrases of today's missing`);
