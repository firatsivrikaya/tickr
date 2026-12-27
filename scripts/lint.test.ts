import { describe, expect, it } from 'vitest';
import { codeOnly, codeProblems, docProblems, styleProblems, undefinedTokens } from './lint';

const lines = (code: string) => codeProblems('a.ts', code).map((p) => p.message.split(' ')[0]);

describe('the lint', () => {
  it.each([
    ['if (x) return;', 'if'],
    ['if (x)\n  return;', 'if'],
    ['for (const a of b) c();', 'for'],
    ['while (x) y();', 'while'],
    ['if (x) {\n} else y();', 'else'],
  ])('finds a body without braces in %j', (code, word) => {
    expect(lines(code)).toEqual([word]);
  });

  it.each([['if (x) {\n}'], ['if (x) {\n} else if (y) {\n} else {\n}'], ['do {\n} while (x);'], ["const s = 'if (x) y';"], ['// if (x) y\n'], ['const r = /if (x) y/;'], ['const t = `if (x) y`;']])(
    'accepts %j',
    (code) => {
      expect(lines(code)).toEqual([]);
    },
  );

  it('finds `in` on a table, which matches inherited names', () => {
    expect(lines('const ok = a.condition in CONDITIONS;')).toEqual(['`in']);
    expect(lines('for (const k in TABLE) {\n}')).toEqual([]);
    expect(lines('const ok = Object.hasOwn(CONDITIONS, a);')).toEqual([]);
  });

  it('catches a formatter built on every call', () => {
    const code = "v.toLocaleString('en-US');\nd.toLocaleDateString(undefined, o);\nd.toLocaleString();";
    expect(codeProblems('src/x.ts', code).map((p) => p.line)).toEqual([1, 2]);
  });

  it('keeps localStorage to the modules that catch its failures', () => {
    expect(codeProblems('src/pane.ts', 'localStorage.setItem(a, b);')).toHaveLength(1);
    expect(codeProblems('src/storage.ts', 'localStorage.setItem(a, b);')).toEqual([]);
  });

  it('keeps storage keys in the table', () => {
    expect(codeProblems('src/pane.ts', "const K = 'tickr:folded';").map((p) => p.message)).toEqual(['storage keys are declared in src/keys.ts']);
    expect(codeProblems('src/ui/panel.ts', 'const K = "tickr-prices";')).toHaveLength(1);
    expect(codeProblems('src/keys.ts', "folded: local('tickr:folded'),")).toEqual([]);
    expect(codeProblems('src/pane.test.ts', "storage.set('tickr:folded', '1');")).toEqual([]);
    expect(codeProblems('src/backup.ts', "format: 'tickr-backup',")).toEqual([]);
    expect(codeProblems('server/a.ts', "const K = 'tickr:x';")).toEqual([]);
  });

  it('isn’t thrown by a regex holding a quote', () => {
    expect(lines("const r = /'/;\nif (x) y();")).toEqual(['if']);
  });

  it('keeps lines where they were', () => {
    expect(codeOnly('a // b\nc').split('\n')).toHaveLength(2);
  });

  it('finds docs naming what doesn’t exist', () => {
    const found = docProblems('d.md', 'See `src/gone.ts` and npm run nothing, then `src/here.ts`.', (p) => p === 'src/here.ts', ['test']);
    expect(found.map((p) => p.message)).toEqual(["src/gone.ts doesn't exist", "there's no npm script called nothing"]);
  });
});

describe('styleProblems', () => {
  it('keeps radii and shadows on the scale', () => {
    const sheet = [
      '.a {', '  border-radius: var(--r-m);', '  box-shadow: var(--shadow-2);', '}',
      '.b {', '  border-radius: var(--r-xl) var(--r-xl) 0 0;', '  box-shadow: inset 2px 0 0 var(--accent);', '}',
      '.c {', '  border-radius: 7px;', '  box-shadow: 0 4px 12px rgb(0 0 0 / 0.3);', '}',
    ].join('\n');
    expect(styleProblems('s.css', sheet).map((p) => p.line)).toEqual([10, 11]);
  });

  it('keeps type on the scale and labels out of capitals', () => {
    const sheet = [
      '.a {', '  font-size: 11px;', '  font-weight: 600;', '}',
      '.b {', '  font-size: 10px;', '  font-weight: 500;', '}',
      '.c {', '  text-transform: uppercase;', '}',
      '.ticker input {', '  text-transform: uppercase;', '}',
    ].join('\n');
    expect(styleProblems('s.css', sheet).map((p) => p.line).sort((a, b) => a - b)).toEqual([6, 7, 10]);
  });

  it('wants hover colours inside a pointer-only media query', () => {
    const sheet = [
      '.a:hover {', '  background: var(--hover);', '}',
      '@media (hover: hover) {', '  .b:hover {', '    color: var(--text);', '  }', '}',
      '.c:hover .remove {', '  visibility: visible;', '}',
      '.d:not(:hover) {', '  color: var(--muted);', '}',
    ].join('\n');
    expect(styleProblems('s.css', sheet).map((p) => p.line)).toEqual([1]);
  });
});

describe('undefinedTokens', () => {
  it('finds a colour no stylesheet or script defines, unless it has a fallback', () => {
    const sheets = [
      { file: 'a.css', text: ':root {\n  --bg: #fff;\n}\n.x {\n  color: var(--primary);\n  background: var(--bg);\n}' },
      { file: 'b.css', text: '.y {\n  width: var(--wide, 10px);\n  height: var(--tall);\n}' },
    ];
    expect(undefinedTokens(sheets, "el.style.setProperty('--tall', '3px')").map((p) => `${p.file}:${p.line}`)).toEqual(['a.css:5']);
  });
});
