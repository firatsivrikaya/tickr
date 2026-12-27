import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface Problem {
  file: string;
  line: number;
  message: string;
}

export function codeOnly(text: string) {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      if (out[i] !== '\n') {
        out[i] = ' ';
      }
    }
  };
  let i = 0;
  let last = '';
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      blank(i, end < 0 ? text.length : end);
      i = end < 0 ? text.length : end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i) + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        j += text[j] === '\\' ? 2 : 1;
      }
      blank(i, j + 1);
      i = j + 1;
      last = c;
    } else if (c === '/' && /[(,=:[!&|?{};+\n]/.test(last || '\n')) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== '\n' && (inClass || text[j] !== '/')) {
        inClass = text[j] === '[' ? true : text[j] === ']' ? false : inClass;
        j += text[j] === '\\' ? 2 : 1;
      }
      blank(i, j + 1);
      i = j + 1;
      last = '/';
    } else {
      if (c.trim()) {
        last = c;
      }
      i++;
    }
  }
  return out.join('');
}

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;

function closeOf(code: string, open: number) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    depth += code[i] === '(' ? 1 : code[i] === ')' ? -1 : 0;
    if (depth === 0) {
      return i;
    }
  }
  return code.length;
}

const nextChar = (code: string, from: number) => code.slice(from).match(/\S/)?.[0] ?? '';

export function codeProblems(file: string, text: string): Problem[] {
  const code = codeOnly(text);
  const problems: Problem[] = [];
  const add = (at: number, message: string) => problems.push({ file, line: lineOf(code, at), message });
  for (const m of code.matchAll(/\b(if|while|for)\s*\(/g)) {
    const end = closeOf(code, m.index + m[0].length - 1);
    const next = nextChar(code, end + 1);
    if (next !== '{' && !(m[1] === 'while' && next === ';')) {
      add(m.index, `${m[1]} needs a braced body on its own lines`);
    }
  }
  for (const m of code.matchAll(/(?<![.\w])else\b(?!\s*[:?,)])/g)) {
    const rest = code.slice(m.index + 4).trimStart();
    if (!rest.startsWith('{') && !rest.startsWith('if')) {
      add(m.index, 'else needs a braced body on its own lines');
    }
  }
  for (const m of code.matchAll(/(?<!for \(const \w+ )\bin\s+([A-Z][A-Za-z_]*)\b/g)) {
    add(m.index, `\`in ${m[1]}\` also matches inherited names like "constructor"; use Object.hasOwn(${m[1]}, key)`);
  }
  for (const m of code.matchAll(/\.toLocale(?:Date|Time)?String\((?!\))/g)) {
    add(m.index, 'this builds a formatter on every call; use numberText or dateText from shared/localeText.ts');
  }
  if (!/^(storage|backup|settingsSync)\.ts$|\.test\.ts$/.test(basename(file))) {
    for (const m of code.matchAll(/\blocalStorage\./g)) {
      add(m.index, 'reach localStorage through read and write in storage.ts, which catch its failures');
    }
  }
  if (/^src\//.test(file) && !/^src\/keys\.ts$|\.test\.ts$/.test(file)) {
    for (const m of text.matchAll(/['"]tickr[:-](?!backup['"])/g)) {
      problems.push({ file, line: lineOf(text, m.index), message: 'storage keys are declared in src/keys.ts' });
    }
  }
  return problems;
}

export function docProblems(file: string, text: string, exists: (path: string) => boolean, scripts: string[]): Problem[] {
  const problems: Problem[] = [];
  for (const m of text.matchAll(/`((?:src|server|shared|scripts|public|docs)\/[\w./-]+\.\w+)`/g)) {
    if (!exists(m[1])) {
      problems.push({ file, line: lineOf(text, m.index), message: `${m[1]} doesn't exist` });
    }
  }
  for (const m of text.matchAll(/\bnpm run ([a-z][\w-]*)/g)) {
    if (!scripts.includes(m[1])) {
      problems.push({ file, line: lineOf(text, m.index), message: `there's no npm script called ${m[1]}` });
    }
  }
  return problems;
}

export function styleProblems(file: string, text: string): Problem[] {
  const problems: Problem[] = [];
  for (const m of text.matchAll(/^\s*border-radius: ([^;]+);/gm)) {
    if (!m[1].split(' ').every((part) => /^(var\(--r-[a-z]+\)|0|50%|2px)$/.test(part))) {
      problems.push({ file, line: lineOf(text, m.index), message: `radius ${m[1]} is off the scale: use --r-s, --r-m, --r-l, --r-xl or --r-pill` });
    }
  }
  for (const m of text.matchAll(/^\s*box-shadow: ([^;]+);/gm)) {
    if (/rgb\(|#[0-9a-f]{3}/i.test(m[1])) {
      problems.push({ file, line: lineOf(text, m.index), message: 'shadows come from --shadow-1, --shadow-2, --shadow-3 or --ring' });
    }
  }
  for (const m of text.matchAll(/^\s*font-size: ([\d.]+)px;/gm)) {
    if (Number(m[1]) < 11) {
      problems.push({ file, line: lineOf(text, m.index), message: `${m[1]}px text is too small to read: 11px is the smallest` });
    }
  }
  for (const m of text.matchAll(/^\s*font-weight: (\d+);/gm)) {
    if (!['400', '600', '650'].includes(m[1])) {
      problems.push({ file, line: lineOf(text, m.index), message: `weight ${m[1]} is off the scale: use 400, 600 or 650` });
    }
  }
  for (const m of text.matchAll(/([^{}]*)\{[^{}]*?\n\s*text-transform: uppercase;/g)) {
    if (!/\binput\b/.test(m[1])) {
      problems.push({ file, line: lineOf(text, m.index + m[0].length), message: 'labels are written in sentence case, not capitals' });
    }
  }
  problems.push(...hoverProblems(file, text));
  return problems;
}

export function undefinedTokens(sheets: { file: string; text: string }[], code: string): Problem[] {
  const defined = new Set([...sheets.map((s) => s.text), code].flatMap((text) => [...text.matchAll(/(--[\w-]+)['"]?\s*[:,)]/g)].filter((m) => text.slice(m.index - 4, m.index) !== 'var(').map((m) => m[1])));
  return sheets.flatMap(({ file, text }) =>
    [...text.matchAll(/var\((--[\w-]+)\)/g)]
      .filter((m) => !defined.has(m[1]))
      .map((m) => ({ file, line: lineOf(text, m.index), message: `${m[1]} isn't defined anywhere, so the whole line is ignored` })),
  );
}

const PAINT = /^(background(-color)?|color|border-color|outline(-offset)?|z-index|transition-duration)$/;

function hoverProblems(file: string, sheet: string): Problem[] {
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const problems: Problem[] = [];
  const open: string[] = [];
  let from = 0;
  let leaf = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      open.push(text.slice(from, i));
      from = i + 1;
      leaf = true;
    } else if (text[i] === '}') {
      const selector = open.pop() ?? '';
      const properties = text.slice(from, i).split(';').filter((d) => d.includes(':')).map((d) => d.split(':')[0].trim());
      const hovers = /:hover/.test(selector.replace(/:not\([^)]*:hover[^)]*\)/g, ''));
      if (leaf && hovers && properties.length && properties.every((p) => PAINT.test(p)) && !open.some((o) => o.includes('hover: hover'))) {
        problems.push({ file, line: lineOf(text, from - 1 - selector.trimStart().length), message: 'a hover colour goes inside @media (hover: hover), so a tap never leaves it stuck' });
      }
      from = i + 1;
      leaf = false;
    }
  }
  return problems;
}

const SKIP = /(^|\/)(bundled|fixtures|node_modules)(\/|$)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !SKIP.test(f))
    .map((f) => join(dir, f));
}

if (import.meta.main) {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string>; dependencies?: object };
  const problems = ['src', 'server', 'shared', 'scripts'].flatMap(sources).flatMap((f) => codeProblems(f, readFileSync(f, 'utf8')));
  for (const doc of ['README.md', 'AGENTS.md', 'ROADMAP.md', 'CONTRIBUTING.md', 'SECURITY.md', 'docs/architecture.md', 'docs/limits.md', 'docs/features.md', 'docs/self-hosting.md', 'docs/releasing.md']) {
    problems.push(...docProblems(doc, readFileSync(doc, 'utf8'), existsSync, Object.keys(pkg.scripts)));
  }
  const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.css'))
    .map((f) => ({ file: join('src', f), text: readFileSync(join('src', f), 'utf8') }));
  const styled = [...sources('src'), 'index.html'].map((f) => readFileSync(f, 'utf8')).join('\n');
  problems.push(...sheets.flatMap((s) => styleProblems(s.file, s.text)), ...undefinedTokens(sheets, styled));
  if (Object.keys(pkg.dependencies ?? {}).length) {
    problems.push({ file: 'package.json', line: 1, message: 'dependencies stays empty (AGENTS.md rule 4)' });
  }
  for (const p of problems) {
    console.error(`${p.file}:${p.line} ${p.message}`);
  }
  process.exitCode = problems.length ? 1 : 0;
}
