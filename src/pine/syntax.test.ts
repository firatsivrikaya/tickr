import { describe, expect, it } from 'vitest';
import { lex, PineSyntaxError } from './lexer.ts';
import { parse } from './parser.ts';

const kinds = (source: string) =>
  lex(source)
    .tokens.filter((t) => t.kind !== 'eof')
    .map((t) => (t.kind === 'newline' || t.kind === 'indent' || t.kind === 'dedent' ? t.kind : t.text));

const syntaxError = (source: string) => {
  try {
    parse(source);
  } catch (e) {
    if (e instanceof PineSyntaxError) {
      return { line: e.line, column: e.column, message: e.message };
    }
    throw e;
  }
  throw new Error('expected a syntax error');
};

describe('lexer', () => {
  it('reads numbers, strings, colours, operators and comments', () => {
    const { tokens, comments } = lex('x = 1.5e2 + .5 // note\ny := "a\\"b" + \'c\'\nc = #FF00aa80');
    expect(tokens.filter((t) => t.kind === 'num').map((t) => [t.value, t.isInt])).toEqual([
      [150, false],
      [0.5, false],
    ]);
    expect(tokens.filter((t) => t.kind === 'str').map((t) => t.text)).toEqual(['a"b', 'c']);
    expect(tokens.find((t) => t.kind === 'color')?.text).toBe('#ff00aa80');
    expect(tokens.find((t) => t.text === ':=')?.kind).toBe('op');
    expect(comments).toEqual([' note']);
  });

  it('reads a triple-quoted string over several lines as one, keeping later line numbers', () => {
    const { tokens } = lex("t = '''one,\n     two\\nthree'''\nx = 1");
    expect(tokens.find((t) => t.kind === 'str')?.text).toBe('one,two\nthree');
    expect(tokens.find((t) => t.text === 'x')?.pos.line).toBe(3);
  });

  it('takes the version from the annotation and, like TradingView, defaults to 1', () => {
    expect(lex('//@version=6\nx = 1').version).toBe(6);
    expect(lex('x = 1').version).toBe(1);
  });

  it('turns indentation into blocks', () => {
    expect(kinds('if a\n    b\nc')).toEqual(['if', 'a', 'newline', 'indent', 'b', 'newline', 'dedent', 'c', 'newline']);
  });

  it('joins wrapped lines', () => {
    expect(kinds('x = a +\n  b')).toEqual(['x', '=', 'a', '+', 'b', 'newline']);
    expect(kinds('x = f(a,\n b)')).toEqual(['x', '=', 'f', '(', 'a', ',', 'b', ')', 'newline']);
    expect(kinds('x = a\n     and b')).toEqual(['x', '=', 'a', 'and', 'b', 'newline']);
    expect(kinds('x = cond\n  ? 1\n  : 2')).toEqual(['x', '=', 'cond', '?', '1', ':', '2', 'newline']);
  });

  it('reports positions of bad characters', () => {
    expect(() => lex('x = 1\ny = @')).toThrowError(PineSyntaxError);
    try {
      lex('x = 1\ny = @');
    } catch (e) {
      expect([(e as PineSyntaxError).line, (e as PineSyntaxError).column]).toEqual([2, 5]);
    }
  });
});

describe('parser', () => {
  it('respects operator precedence', () => {
    const [stmt] = parse('x = 1 + 2 * 3 > 4 and not y or z ? a : b').body;
    expect(stmt.kind).toBe('decl');
    if (stmt.kind !== 'decl') {
      return;
    }
    const e = stmt.value;
    expect(e.kind).toBe('ternary');
    if (e.kind !== 'ternary') {
      return;
    }
    expect(e.cond.kind === 'binary' && e.cond.op).toBe('or');
  });

  it('parses declarations, functions and control flow', () => {
    const { body } = parse(`//@version=5
var float total = 0.0
float[] xs = array.new<float>()
[a, b] = f(1, len=2)
total += a
add(x, y = 1) => x + y
avg(src, n) =>
    s = 0.0
    for i = 0 to n - 1 by 1
        s += src[i]
    s / n
label = switch mode
    "a" => 1
    "b" => 2
    => 3
for [i, v] in xs
    if v > 0
        continue
    else if v < -5
        break
while total > 10
    total -= 1
`);
    expect(body.map((s) => s.kind)).toEqual(['decl', 'decl', 'tupledecl', 'assign', 'func', 'func', 'decl', 'expr', 'expr']);
    const first = body[0];
    expect(first.kind === 'decl' && [first.mode, first.type]).toEqual(['var', 'float']);
    const fn = body[4];
    expect(fn.kind === 'func' && fn.params.map((p) => [p.name, p.fallback?.kind ?? null])).toEqual([
      ['x', null],
      ['y', 'num'],
    ]);
  });

  it('parses if as an expression', () => {
    const [stmt] = parse('x = if a\n    1\nelse\n    2').body;
    expect(stmt.kind === 'decl' && stmt.value.kind).toBe('if');
  });

  it('reports syntax errors with line and column', () => {
    expect(syntaxError('x = (1 + 2\ny = 3')).toMatchObject({ line: 2 });
    expect(syntaxError('x = 1\ny = * 2')).toMatchObject({ line: 2, column: 5 });
    expect(syntaxError('x = 1\n        y = 2')).toMatchObject({ line: 2 });
  });

  it('rejects language features tickr does not run', () => {
    expect(syntaxError('//@version=5\nimport user/lib/1 as lib')).toMatchObject({ line: 2, column: 1 });
    expect(syntaxError('//@version=5\ntype Point\nfloat x = 1')).toMatchObject({ line: 3, column: 1 });
  });
});
