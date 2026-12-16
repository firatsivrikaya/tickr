#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const repo = resolve(here, '../../..');

const MUTANTS = [
  ['no-tombstone', 'shared/trades.ts', 'if (!removed.has(t.id)) {', 'if (true) {'],
  ['replace-ignored', 'src/tradeBook.ts', '...(replace ? { replace } : {}),', ''],
  ['replace-keeps-removed', 'shared/trades.ts', 'removed.delete(id);', ''],
  ['replace-no-id', 'shared/trades.ts', 'const replace = change.replace?.id === copy.restored ? undefined : change.replace;', 'const replace = change.replace;'],
  ['merge-resets', 'shared/trades.ts', 'trades.set(t.id, keepPortfolio(t, trades.get(t.id)));', 'trades.set(t.id, t);'],
  ['old-restore-resets', 'shared/trades.ts', 'replace.portfolios ? t : keepPortfolio(t, held.get(t.id))', 't'],
  ['refill-skips-portfolio', 'src/tradeBook.ts', 'return placed === held ? undefined : placed;', 'return undefined;'],
  ['outbox-drops-move', 'src/outbox.ts', 'items[t.id] = this.keep(t, items[t.id]);', 'items[t.id] = t;'],
  ['set-keeps-removed', 'shared/trades.ts', 'if (replace) {\n      removed.delete(t.id);\n    }', ''],
  ['replace-no-removed', 'shared/trades.ts', 'for (const t of copy.trades) {\n      removed.add(t.id);\n    }', ''],
  ['replace-not-cleared', 'src/tradeBook.ts', 'this.restoring = null;\n      write(KEYS.tradesRestored, null);', ''],
  ['replace-cleared-any', 'src/tradeBook.ts', 'if (replace && this.restoring === replace) {', 'if (replace) {'],
  ['restore-needs-outbox', 'src/tradeBook.ts', 'portfolios.sent.length && !replace) {', 'portfolios.sent.length) {'],
  ['fill-while-restoring', 'src/tradeBook.ts', 'if (this.restoring || this.store === copy.store', 'if (this.store === copy.store'],
  ['take-while-restoring', 'src/tradeBook.ts', 'if (this.restoring) {\n      return;\n    }\n    const trades', 'const trades'],
  ['send-no-store-compare', 'src/tradeBook.ts', 'return sent.store === copy.store ? sent : null;', 'return sent;'],
  ['outbox-no-reread', 'src/outbox.ts', 'this.items = read(this.key) ?? this.items;', ''],
  ['ack-before-disk', 'server/trades.ts', 'await this.file.save(this.copy);', 'void this.file.save(this.copy);'],
  ['restore-keeps-outbox', 'src/tradeBook.ts', 'this.outbox.clear();', ''],
  ['stream-no-store', 'src/tradeBook.ts', ' || data.store !== this.store', ''],
  ['bad-reply-latches', 'src/tradeBook.ts', 'if (this.version === null) {', 'if (true) {'],
  ['404-latches', 'src/tradeBook.ts', 'if (res?.status === 404 && this.version === null) {', 'if (res?.status === 404) {'],
  ['send-clears-all', 'src/outbox.ts', 'if (same(items[id], t)) {', 'if (true) {'],
];

function vitest() {
  for (let dir = repo; dir !== dirname(dir); dir = dirname(dir)) {
    const bin = join(dir, 'node_modules/.bin/vitest');
    if (existsSync(bin)) {
      return bin;
    }
  }
  throw new Error('vitest not found: run npm install in the repo');
}

const replay = (code) =>
  spawnSync(vitest(), ['run', '--config', join(here, 'replay.config.mjs')], {
    cwd: here,
    encoding: 'utf8',
    env: { ...process.env, TICKR_REPO: code },
  });

const copy = mkdtempSync(join(homedir(), '.cache', 'trade-sync-code-'));
let failed = 0;
try {
  for (const entry of ['src', 'server', 'shared', 'tsconfig.json']) {
    cpSync(join(repo, entry), join(copy, entry), { recursive: true });
  }
  if (replay(copy).status !== 0) {
    console.log('FAIL the untouched copy should pass');
    failed++;
  }
  for (const [name, file, from, to] of MUTANTS) {
    const path = join(copy, file);
    const original = readFileSync(path, 'utf8');
    if (!original.includes(from)) {
      console.log(`FAIL ${name}: the code it edits has moved`);
      failed++;
      continue;
    }
    writeFileSync(path, original.replace(from, to));
    const r = replay(copy);
    writeFileSync(path, original);
    const caught = [...(r.stdout + r.stderr).matchAll(/FAIL\s+replay\.vtest\.ts > (?:promises kept|portfolios) > ([^\n]+)/g)].map((m) => m[1].slice(0, 40));
    failed += caught.length ? 0 : 1;
    console.log(`${caught.length ? 'ok  ' : 'FAIL'} ${name}: ${caught.length ? `caught by ${[...new Set(caught)].join('; ')}` : 'no guard failed'}`);
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
