import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Development only: reads each bundled script's published source from TradingView to see whether its author has
// updated it. The app never calls TradingView. With --update, changed files are rewritten for review; run the checks
// and look at them on a chart before committing.

const DIR = 'src/pine/bundled';
const HEADER = /^(\/\/ .+ published as an open-source (?:script|library) on TradingView:)\n\/\/ (https:\/\/\S+?)(?: \(version of [\d-]+\))?\.\n(\/\/ Bundled with tickr.*)\n/;
const AGENT = { 'User-Agent': 'Mozilla/5.0' };
const update = process.argv.includes('--update');

const titleOf = (source: string) => /^\s*(?:indicator|study|strategy|library)\(\s*(?:title\s*=\s*)?["']([^"']+)/m.exec(source)?.[1] ?? null;
const normal = (source: string) => `${source.replace(/\r\n/g, '\n').trimEnd()}\n`;

interface Published {
  // As published, kept byte for byte in the file; compared with line endings and trailing space evened out.
  raw: string;
  source: string;
  date: string;
}

async function published(url: string, title: string | null): Promise<Published | null> {
  const page = await (await fetch(url, { headers: AGENT })).text();
  const ids = [...new Set(page.match(/PUB;[A-Za-z0-9]+/g) ?? [])];
  const found: Published[] = [];
  for (const id of ids) {
    const res = await fetch(`https://pine-facade.tradingview.com/pine-facade/get/${encodeURIComponent(id)}/last`, { headers: AGENT });
    if (!res.ok) {
      continue;
    }
    const body = (await res.json()) as { source?: string; updated?: string; created?: string };
    if (typeof body.source === 'string') {
      found.push({ raw: body.source, source: normal(body.source), date: (body.updated ?? body.created ?? '').slice(0, 10) });
    }
  }
  // A page also lists other scripts; ours is the one with the same title, or the only one.
  return found.find((p) => titleOf(p.source) === title) ?? (found.length === 1 ? found[0] : null);
}

let changed = 0;
let failed = 0;
for (const file of readdirSync(DIR).filter((f) => f.endsWith('.pine')).sort()) {
  const path = `${DIR}/${file}`;
  const text = readFileSync(path, 'utf8');
  const header = HEADER.exec(text);
  if (!header) {
    console.log(`${file}: no credit header`);
    failed++;
    continue;
  }
  const ours = normal(text.slice(header[0].length));
  const latest = await published(header[2], titleOf(ours)).catch(() => null);
  if (!latest) {
    console.log(`${file}: couldn't read its published source`);
    failed++;
    continue;
  }
  if (latest.source === ours) {
    console.log(`${file}: up to date`);
    continue;
  }
  changed++;
  console.log(`${file}: updated ${latest.date || '(no date)'}${update ? ', rewritten' : ''}`);
  if (update) {
    const version = latest.date ? ` (version of ${latest.date})` : '';
    writeFileSync(path, `${header[1]}\n// ${header[2]}${version}.\n${header[3]}\n${latest.raw}`);
  }
}
console.log(`${changed} changed, ${failed} unreadable${changed && !update ? '; run with --update to rewrite them' : ''}`);
if (failed > 0) {
  process.exitCode = 1;
}
