import type { Pos } from './ast.ts';

export class PineSyntaxError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, pos: Pos) {
    super(message);
    this.line = pos.line;
    this.column = pos.column;
  }
}

export type TokenKind = 'num' | 'str' | 'color' | 'ident' | 'kw' | 'op' | 'newline' | 'indent' | 'dedent' | 'eof';

export interface Token {
  kind: TokenKind;
  text: string;
  pos: Pos;
  value?: number;
  isInt?: boolean;
}

const KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'to',
  'by',
  'in',
  'while',
  'switch',
  'var',
  'varip',
  'and',
  'or',
  'not',
  'true',
  'false',
  'na',
  'break',
  'continue',
  'import',
  'export',
  'method',
  'type',
  'enum',
]);

const CONTEXTUAL = new Set(['type', 'enum', 'method']);

const OPERATORS = [':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '=>', '+', '-', '*', '/', '%', '=', '<', '>', '?', ':', '(', ')', '[', ']', ',', '.'];

// Sticky, so each matches where the scan is rather than on a copy of the rest of the line.
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const COLOR = /#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})\b/y;
const OPERATOR = new RegExp(OPERATORS.map((o) => o.replace(/[.*+?()[\]]/g, '\\$&')).join('|'), 'y');

const isDigit = (c: number) => c >= 48 && c <= 57;
const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

const at = (re: RegExp, text: string, i: number) => {
  re.lastIndex = i;
  return re.exec(text);
};

// Tokens that cannot end a statement, so a line ending in one continues on the next line.
const CONTINUES = new Set(['+', '-', '*', '/', '%', '=', ':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<', '>', '<=', '>=', '?', ':', ',', 'and', 'or', 'not', '.']);
// Tokens that cannot start a statement, so a line starting with one continues the previous line.
const LEADS = new Set(['and', 'or', '?', ':', '*', '/', '%', '.', '==', '!=', '<', '>', '<=', '>=', ',', ')', ']']);

interface Line {
  level: number;
  tokens: Token[];
  pos: Pos;
}

export interface Lexed {
  tokens: Token[];
  comments: string[];
  version: number;
}

function scanLine(text: string, line: number, depth: { n: number }, comments: string[]): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const column = i + 1;
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      comments.push(text.slice(i + 2));
      break;
    }
    const pos = { line, column };
    const code = text.charCodeAt(i);
    if (isDigit(code) || (ch === '.' && isDigit(text.charCodeAt(i + 1)))) {
      const t = at(NUMBER, text, i)![0];
      out.push({ kind: 'num', text: t, pos, value: Number(t), isInt: !/[.eE]/.test(t) });
      i += t.length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let value = '';
      while (j < text.length && text[j] !== ch) {
        if (text[j] === '\\' && j + 1 < text.length) {
          const e = text[j + 1];
          value += e === 'n' ? '\n' : e === 't' ? '\t' : e;
          j += 2;
        } else {
          value += text[j++];
        }
      }
      if (j >= text.length) {
        throw new PineSyntaxError('Unterminated string', pos);
      }
      out.push({ kind: 'str', text: value, pos });
      i = j + 1;
      continue;
    }
    if (ch === '#') {
      const m = at(COLOR, text, i);
      if (!m) {
        throw new PineSyntaxError('Invalid color literal', pos);
      }
      out.push({ kind: 'color', text: `#${m[1].toLowerCase()}`, pos });
      i += m[0].length;
      continue;
    }
    if (isNameStart(code)) {
      const name = at(NAME, text, i)![0];
      out.push({ kind: KEYWORDS.has(name) ? 'kw' : 'ident', text: name, pos });
      i += name.length;
      continue;
    }
    const op = at(OPERATOR, text, i)?.[0];
    if (!op) {
      throw new PineSyntaxError(`Unexpected character '${ch}'`, pos);
    }
    if (op === '(' || op === '[') {
      depth.n++;
    }
    if (op === ')' || op === ']') {
      depth.n = Math.max(0, depth.n - 1);
    }
    out.push({ kind: 'op', text: op, pos });
    i += op.length;
  }
  // `type`, `enum` and `method` only declare something at the start of a line, before a name (`type Point`);
  // anywhere else they are ordinary names, which older scripts use them as.
  out.forEach((t, k) => {
    if (t.kind !== 'kw' || !CONTEXTUAL.has(t.text)) {
      return;
    }
    const leads = k === 0 || (k === 1 && out[0].text === 'export');
    if (!leads || out[k + 1]?.kind !== 'ident') {
      t.kind = 'ident';
    }
  });
  return out;
}

const indentOf = (text: string) => {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') {
      width++;
    } else if (ch === '\t') {
      width += 4;
    } else {
      break;
    }
  }
  return width;
};

// A string from the quote at i, as one line: what it holds, the line breaks it was wrapped over, and where it ends;
// null when it doesn't end. A wrap drops the break and the indent after it, and `\n` writes a real break. Without
// triple quotes, only a line indented as a wrapped one continues it, so a missing quote is reported on its own line.
function readString(text: string, i: number) {
  const q = text[i];
  const triple = text.startsWith(q.repeat(3), i);
  const close = triple ? q.repeat(3) : q;
  let body = '';
  let breaks = 0;
  let j = i + close.length;
  let from = j;
  while (j < text.length && !text.startsWith(close, j)) {
    const c = text[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '\n') {
      const indent = /^[ \t]*/.exec(text.slice(j + 1, j + 81))![0];
      const k = j + 1 + indent.length;
      if (!triple && (indentOf(indent) % 4 === 0 || k >= text.length || text[k] === '\n')) {
        return null;
      }
      body += text.slice(from, j);
      breaks++;
      j = from = k;
      continue;
    }
    if (triple && c === q) {
      body += `${text.slice(from, j)}\\`;
      from = j;
    }
    j++;
  }
  if (j >= text.length) {
    return null;
  }
  return { folded: q + body + text.slice(from, j) + q, breaks, end: j + close.length };
}

// Each string wrapped over several lines becomes a one-line string, and the breaks it held move to the end of its line
// so the lines after it keep their numbers.
const SPECIAL = /["'\n/]/g;

function foldStrings(source: string) {
  const text = source.replace(/\r\n/g, '\n');
  let out = '';
  let held = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const string = ch === '"' || ch === "'" ? readString(text, i) : null;
    if (ch === '\n') {
      out += '\n'.repeat(held + 1);
      held = 0;
      i++;
    } else if (string) {
      out += string.folded;
      held += string.breaks;
      i = string.end;
    } else if (ch === '"' || ch === "'" || (ch === '/' && text[i + 1] === '/')) {
      const end = text.indexOf('\n', i);
      out += text.slice(i, end < 0 ? text.length : end);
      i = end < 0 ? text.length : end;
    } else {
      SPECIAL.lastIndex = i + 1;
      const next = SPECIAL.exec(text)?.index ?? text.length;
      out += text.slice(i, next);
      i = next;
    }
  }
  return out;
}

export function lex(source: string): Lexed {
  const comments: string[] = [];
  const lines: Line[] = [];
  const depth = { n: 0 };
  foldStrings(source).split('\n').forEach((text, k) => {
    const lineNo = k + 1;
    const inside = depth.n > 0;
    const tokens = scanLine(text, lineNo, depth, comments);
    if (tokens.length === 0) {
      return;
    }
    const width = indentOf(text);
    const last = lines[lines.length - 1];
    const tail = last?.tokens[last.tokens.length - 1];
    const continues =
      last &&
      (inside || width % 4 !== 0 || (tail && tail.kind !== 'str' && CONTINUES.has(tail.text)) || LEADS.has(tokens[0].text));
    if (continues) {
      last.tokens.push(...tokens);
    } else {
      lines.push({ level: width / 4, tokens, pos: { line: lineNo, column: width + 1 } });
    }
  });

  const tokens: Token[] = [];
  const stack = [0];
  for (const line of lines) {
    const top = stack[stack.length - 1];
    if (line.level > top) {
      if (line.level !== top + 1) {
        throw new PineSyntaxError('Unexpected indentation', line.pos);
      }
      stack.push(line.level);
      tokens.push({ kind: 'indent', text: '', pos: line.pos });
    } else {
      while (line.level < stack[stack.length - 1]) {
        stack.pop();
        tokens.push({ kind: 'dedent', text: '', pos: line.pos });
      }
    }
    tokens.push(...line.tokens);
    tokens.push({ kind: 'newline', text: '', pos: line.tokens[line.tokens.length - 1].pos });
  }
  const end = { line: lines.length ? lines[lines.length - 1].pos.line + 1 : 1, column: 1 };
  while (stack.length > 1) {
    stack.pop();
    tokens.push({ kind: 'dedent', text: '', pos: end });
  }
  tokens.push({ kind: 'eof', text: '', pos: end });

  const versionLine = comments.find((c) => /^\s*@version\s*=\s*\d+/.test(c));
  // Without a version line a script is Pine v1, as on TradingView.
  const version = versionLine ? Number(/\d+/.exec(versionLine)![0]) : 1;
  return { tokens, comments, version };
}
