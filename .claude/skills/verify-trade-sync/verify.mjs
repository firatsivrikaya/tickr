#!/usr/bin/env node
// Usage: verify.mjs [--only REGEX] [--keep DIR] [--no-drift]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const here = dirname(new URL(import.meta.url).pathname);
const { values: flags } = parseArgs({
  options: { only: { type: 'string' }, keep: { type: 'string' }, 'no-drift': { type: 'boolean' } },
});
const { defaults, rows, tlc, java, covered, syncCommit } = JSON.parse(readFileSync(join(here, 'checks.json'), 'utf8'));
const only = flags.only ? new RegExp(flags.only) : null;
const repo = resolve(here, '../../..');

function drift() {
  if (flags['no-drift'] || !syncCommit) {
    return [];
  }
  const out = spawnSync('git', ['diff', '--name-only', syncCommit, '--', ...covered], { cwd: repo, encoding: 'utf8' });
  return out.status === 0 ? out.stdout.split('\n').filter(Boolean) : [`git diff failed: ${out.stderr.trim()}`];
}

const mise = (...args) => execFileSync('mise', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function tools() {
  mise('install', '-q', java, tlc);
  return { jar: join(mise('where', tlc), 'tla2tools.jar'), javaBin: mise('which', 'java', '--tool', java) };
}

function literal(v) {
  if (Array.isArray(v)) {
    return `{${v.map(literal).join(', ')}}`;
  }
  return typeof v === 'boolean' ? String(v).toUpperCase() : JSON.stringify(v);
}

const moduleOf = (row) => row.module ?? 'TradeSync';

function config(row) {
  const constants = { ...defaults[moduleOf(row)], ...row.constants };
  const lines = ['SPECIFICATION Spec', 'CONSTANTS'];
  for (const [k, v] of Object.entries(constants)) {
    lines.push(`  ${k} = ${literal(v)}`);
  }
  if (moduleOf(row) === 'TradeSync') {
    lines.push('CONSTRAINT WithinBounds');
  }
  lines.push(`INVARIANT ${row.rule}`, 'CHECK_DEADLOCK FALSE');
  return `${lines.join('\n')}\n`;
}

// TLC prints a value as one TLA+ expression, possibly over several lines. Steps are told as what changed.
function readTrace(out) {
  const states = [];
  let current = null;
  let last = null;
  for (const line of out.split('\n')) {
    const head = line.match(/^State (\d+): (?:<([A-Za-z]+)|Initial predicate)/);
    if (head) {
      current = { action: head[2] ?? 'Init', vars: {} };
      states.push(current);
      last = null;
      continue;
    }
    const assign = line.match(/^\/\\ (\w+) = (.*)$/);
    if (current && assign) {
      last = assign[1];
      current.vars[last] = assign[2];
    } else if (current && last && line.startsWith(' ')) {
      current.vars[last] += ` ${line.trim()}`;
    } else if (current && line.trim() === '') {
      current = null;
    }
  }
  const parsed = states.map((s) => Object.fromEntries(Object.entries(s.vars).map(([k, v]) => [k, parseValue(v)])));
  return states.map((s, i) => {
    const changed = i ? diff(parsed[i - 1], parsed[i], '') : [];
    return [`${i}. ${s.action}`, ...changed.map((c) => `     ${c}`)].join('\n');
  });
}

function parseValue(text) {
  const tokens = text.match(/<<|>>|\|->|"[^"]*"|[\[\]{},]|[^\s\[\]{},<>"|]+/g) ?? [];
  let at = 0;
  const list = (end) => {
    const out = [];
    while (tokens[at] !== end) {
      out.push(value());
      if (tokens[at] === ',') {
        at++;
      }
    }
    at++;
    return out;
  };
  const value = () => {
    const token = tokens[at++];
    if (token === '<<') {
      return list('>>');
    }
    if (token === '{') {
      return list('}');
    }
    if (token === '[') {
      const out = {};
      while (tokens[at] !== ']') {
        const key = tokens[at];
        at += 2;
        out[key] = value();
        if (tokens[at] === ',') {
          at++;
        }
      }
      at++;
      return out;
    }
    return token.startsWith('"') ? token.slice(1, -1) : token;
  };
  return value();
}

function diff(a, b, path) {
  const same = JSON.stringify(a) === JSON.stringify(b);
  if (same) {
    return [];
  }
  const nested = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const pair = Array.isArray(a) && Array.isArray(b) && a.some((v) => nested(v));
  if ((nested(a) && nested(b)) || pair) {
    return Object.keys(b).flatMap((k) => diff(a[k], b[k], pair ? `${path}[${Number(k) + 1}]` : path ? `${path}.${k}` : k));
  }
  return [`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`];
}

function run(row, { jar, javaBin }, keep) {
  // Not the system temp folder: on tmpfs, a large row's TLC state queue can fill it.
  const scratch = join(homedir(), '.cache', 'verify-trade-sync');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'run-'));
  try {
    writeFileSync(join(dir, 'run.cfg'), config(row));
    const module = moduleOf(row);
    writeFileSync(join(dir, `${module}.tla`), readFileSync(join(here, `${module}.tla`)));
    const started = Date.now();
    const r = spawnSync(
      javaBin,
      ['-Xmx4g', '-XX:+UseParallelGC', '-cp', jar, 'tlc2.TLC', '-workers', '8', '-fp', '0', '-config', 'run.cfg',
        '-metadir', join(dir, 'meta'), module],
      { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 },
    );
    const out = r.stdout + r.stderr;
    const stats = [...out.matchAll(/([\d,]+) states generated, ([\d,]+) distinct states found/g)].pop();
    const distinct = stats?.[2] ?? '?';
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    let outcome;
    if (out.includes('Model checking completed. No error has been found.')) {
      outcome = 'holds';
    } else if (out.includes(`Invariant ${row.rule} is violated`)) {
      outcome = 'breaks';
    } else {
      outcome = 'error';
    }
    const trace = outcome === 'breaks' ? readTrace(out) : [];
    if (keep) {
      mkdirSync(keep, { recursive: true });
      writeFileSync(join(keep, `${row.name}.out`), out);
      writeFileSync(join(keep, `${row.name}.trace`), trace.join('\n') + '\n');
    }
    return { outcome, distinct, seconds, steps: trace.length - 1, tail: outcome === 'error' ? out.slice(-600) : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function vitest() {
  for (let dir = repo; ; dir = dirname(dir)) {
    const bin = join(dir, 'node_modules/.bin/vitest');
    if (existsSync(bin)) {
      return bin;
    }
    if (dir === dirname(dir)) {
      throw new Error('vitest not found: run npm install in the repo');
    }
  }
}

const stale = drift();
const chosen = rows.filter((r) => !only || only.test(r.name));
const toolset = tools();
let failed = 0;
if (!only) {
  const replay = spawnSync(vitest(), ['run', '--config', join(here, 'replay.config.mjs')], {
    cwd: here,
    encoding: 'utf8',
    env: { ...process.env, TICKR_REPO: repo },
  });
  const ok = replay.status === 0;
  failed += ok ? 0 : 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} replay of every finding and guard on the real code`);
  if (!ok) {
    console.log((replay.stdout + replay.stderr).split('\n').filter((l) => /FAIL|AssertionError|Error:/.test(l)).join('\n'));
  }
}
for (const row of chosen) {
  const r = run(row, toolset, flags.keep);
  const ok = r.outcome === row.expect;
  failed += ok ? 0 : 1;
  const path = r.outcome === 'breaks' ? `, ${r.steps} steps` : '';
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${row.name}: ${row.rule} ${r.outcome} (expected ${row.expect}), ${r.distinct} states${path}, ${r.seconds}s`);
  if (r.tail) {
    console.log(r.tail);
  }
}
for (const f of stale) {
  console.log(`DRIFT ${f} changed since sync commit ${syncCommit}: confirm the model still describes it`);
}
process.exit(failed || stale.length ? 1 : 0);
