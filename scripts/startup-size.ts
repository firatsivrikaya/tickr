import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET = 150 * 1024;

const html = readFileSync('dist/index.html', 'utf8');
const files = [...html.matchAll(/<(?:script[^>]*\bsrc|link[^>]*rel="modulepreload"[^>]*\bhref)="\/([^"]+\.js)"/g)].map((m) => m[1]);
let total = 0;
for (const file of files) {
  total += gzipSync(readFileSync(`dist/${file}`)).length;
}
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
console.log(`Startup JS: ${kb(total)} gzipped across ${files.length} files (backstop ${kb(BUDGET)})`);
if (files.length === 0 || total > BUDGET) {
  process.exit(1);
}
