import type { AssignOp, BinaryOp, Block, Expr, FieldDef, NamedArg, Param, Pos, Script, Stmt, SwitchCase } from './ast.ts';
import { PineSyntaxError, lex, type Token } from './lexer.ts';

const QUALIFIERS = new Set(['simple', 'series', 'const', 'input']);
const ASSIGN_OPS = new Set([':=', '+=', '-=', '*=', '/=', '%=']);
const BLOCK_STARTS = new Set(['if', 'for', 'while', 'switch']);

const BINARY: { ops: string[]; next: number }[] = [
  { ops: ['or'], next: 1 },
  { ops: ['and'], next: 2 },
  { ops: ['==', '!='], next: 3 },
  { ops: ['<', '>', '<=', '>='], next: 4 },
  { ops: ['+', '-'], next: 5 },
  { ops: ['*', '/', '%'], next: 6 },
];

class Parser {
  private i = 0;
  private readonly tokens: Token[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private get t() {
    return this.tokens[this.i];
  }

  private kind() {
    return this.tokens[this.i].kind;
  }

  private peek(k = 1) {
    return this.tokens[Math.min(this.i + k, this.tokens.length - 1)];
  }

  private is(text: string, k = 0) {
    const t = this.peek(k);
    return (t.kind === 'op' || t.kind === 'kw') && t.text === text;
  }

  private next() {
    return this.tokens[this.i++];
  }

  private fail(message: string, pos: Pos = this.t.pos): never {
    throw new PineSyntaxError(message, pos);
  }

  private describe(t: Token) {
    if (t.kind === 'newline') {
      return 'end of line';
    }
    if (t.kind === 'eof') {
      return 'end of script';
    }
    if (t.kind === 'indent') {
      return 'indented block';
    }
    if (t.kind === 'dedent') {
      return 'end of block';
    }
    return `'${t.text}'`;
  }

  private expect(text: string) {
    if (!this.is(text)) {
      this.fail(`Expected '${text}' but found ${this.describe(this.t)}`);
    }
    return this.next();
  }

  private ident() {
    if (this.t.kind !== 'ident') {
      this.fail(`Expected a name but found ${this.describe(this.t)}`);
    }
    return this.next().text;
  }

  private endOfStatement() {
    // Older scripts put several statements on one line, separated by commas: `a = 1, b = 2`.
    if (this.t.kind === 'newline' || (this.t.kind === 'op' && this.t.text === ',')) {
      this.next();
    } else if (this.t.kind !== 'eof' && this.t.kind !== 'dedent') {
      this.fail(`Unexpected ${this.describe(this.t)}`);
    }
  }

  script(): Block {
    const body: Block = [];
    while (this.t.kind !== 'eof') {
      if (this.t.kind === 'newline') {
        this.next();
        continue;
      }
      if (this.t.kind === 'indent') {
        this.fail('Unexpected indentation');
      }
      body.push(this.statement());
    }
    return body;
  }

  private block(): Block {
    if (this.t.kind !== 'newline') {
      this.fail(`Expected end of line before a block but found ${this.describe(this.t)}`);
    }
    this.next();
    if (this.kind() !== 'indent') {
      this.fail('Expected an indented block');
    }
    this.next();
    const body: Block = [];
    while (this.kind() !== 'dedent' && this.kind() !== 'eof') {
      if (this.t.kind === 'newline') {
        this.next();
        continue;
      }
      body.push(this.statement());
    }
    if (this.kind() === 'dedent') {
      this.next();
    }
    return body;
  }

  private statement(): Stmt {
    const t = this.t;
    const pos = t.pos;
    if (t.kind === 'kw') {
      if (t.text === 'import') {
        return this.importLibrary();
      }
      if (t.text === 'type' || t.text === 'enum') {
        return this.typeDef(t.text);
      }
      if (t.text === 'method') {
        this.next();
        return { ...this.functionDef(), method: true };
      }
      if (t.text === 'export') {
        this.next();
        return this.statement();
      }
      if (t.text === 'break' || t.text === 'continue') {
        this.next();
        this.endOfStatement();
        return { kind: t.text, pos };
      }
      if (t.text === 'var' || t.text === 'varip') {
        this.next();
        return this.declaration(t.text, pos);
      }
    }
    if (this.is('[') && this.isTupleDecl()) {
      return this.tupleDecl(pos);
    }
    if (t.kind === 'ident') {
      if (this.is('(', 1) && this.isFunctionDef()) {
        return this.functionDef();
      }
      // A qualifier comes before a type; `input <= 1` uses a variable that happens to be named input.
      if ((QUALIFIERS.has(t.text) && this.peek(1).kind === 'ident') || this.isTypedDecl()) {
        return this.declaration(null, pos);
      }
      const op = this.peek(1);
      if (op.kind === 'op' && ASSIGN_OPS.has(op.text)) {
        const name = this.next().text;
        this.next();
        const value = this.valueOrBlock();
        return { kind: 'assign', pos, name, op: op.text as AssignOp, value };
      }
      if (op.kind === 'op' && op.text === '=') {
        const name = this.next().text;
        this.next();
        return { kind: 'decl', pos, mode: null, type: null, name, value: this.valueOrBlock() };
      }
    }
    const expr = this.expressionOrBlock();
    const op = this.t;
    if (expr.kind === 'member' && op.kind === 'op' && ASSIGN_OPS.has(op.text)) {
      this.next();
      return { kind: 'fieldassign', pos, object: expr.object, field: expr.name, op: op.text as AssignOp, value: this.valueOrBlock() };
    }
    if (!this.isBlockExpr(expr)) {
      this.endOfStatement();
    }
    return { kind: 'expr', pos, expr };
  }

  // `import Author/Name/1 as alias`; the alias defaults to the library's name.
  private importLibrary(): Stmt {
    const pos = this.next().pos;
    const path = [this.ident()];
    while (this.t.kind === 'op' && this.t.text === '/') {
      this.next();
      path.push(this.next().text);
    }
    if (path.length < 2) {
      this.fail('Expected a library path such as Author/Name/1');
    }
    let alias = path[1];
    if (this.t.text === 'as') {
      this.next();
      alias = this.ident();
    }
    this.endOfStatement();
    return { kind: 'import', pos, library: path[1], alias };
  }

  // `type Name` or `enum Name`, then an indented line per field (`float price = 0`) or member (`up = "Up"`).
  private typeDef(kind: 'type' | 'enum'): Stmt {
    const pos = this.next().pos;
    const name = this.ident();
    if (this.t.kind !== 'newline') {
      this.fail(`Expected the ${kind === 'type' ? 'fields' : 'members'} of '${name}' on the next lines`);
    }
    this.next();
    const fields: FieldDef[] = [];
    if (this.kind() !== 'indent') {
      this.fail(`Expected the ${kind === 'type' ? 'fields' : 'members'} of '${name}' on indented lines`);
    }
    this.next();
    while (this.kind() !== 'dedent' && this.kind() !== 'eof') {
      if (this.t.kind === 'newline') {
        this.next();
        continue;
      }
      const at = this.t.pos;
      if (kind === 'type') {
        this.skipType();
      }
      const field = this.ident();
      let value: Expr | null = null;
      if (this.is('=')) {
        this.next();
        value = this.expression();
      }
      this.endOfStatement();
      fields.push({ name: field, value, pos: at });
    }
    if (this.kind() === 'dedent') {
      this.next();
    }
    return kind === 'type' ? { kind: 'type', pos, name, fields } : { kind: 'enum', pos, name, members: fields };
  }

  // How many tokens from k on spell a type: `float`, `chart.point`, `array<float>`, `float[]` or a user-defined type;
  // 0 when none does.
  private typeLength(k: number) {
    if (this.peek(k).kind !== 'ident') {
      return 0;
    }
    let n = 1;
    while (this.is('.', k + n) && this.peek(k + n + 1).kind === 'ident') {
      n += 2;
    }
    if (this.is('<', k + n)) {
      let depth = 0;
      for (let j = k + n; ; j++) {
        const u = this.peek(j);
        if (u.kind === 'eof' || u.kind === 'newline') {
          return 0;
        }
        if (u.text === '<') {
          depth++;
        }
        if (u.text === '>' && --depth === 0) {
          return j - k + 1;
        }
      }
    }
    if (this.is('[', k + n) && this.is(']', k + n + 1)) {
      return n + 2;
    }
    return n;
  }

  // A type in front of a name, consumed and returned (`array` for `float[]`, the base name for generics).
  private skipType(): string | undefined {
    while (this.t.kind === 'ident' && QUALIFIERS.has(this.t.text) && this.peek(1).kind === 'ident') {
      this.next();
    }
    const n = this.typeLength(0);
    if (n === 0 || this.peek(n).kind !== 'ident') {
      return undefined;
    }
    const tokens: string[] = [];
    for (let k = 0; k < n; k++) {
      tokens.push(this.next().text);
    }
    const end = tokens.findIndex((t) => t === '<' || t === '[');
    if (tokens[end] === '[') {
      return 'array';
    }
    return tokens.slice(0, end < 0 ? n : end).join('');
  }

  private isBlockExpr(e: Expr) {
    return e.kind === 'if' || e.kind === 'for' || e.kind === 'forin' || e.kind === 'while' || e.kind === 'switch';
  }

  private valueOrBlock(): Expr {
    const e = this.expressionOrBlock();
    if (!this.isBlockExpr(e)) {
      this.endOfStatement();
    }
    return e;
  }

  private expressionOrBlock(): Expr {
    if (this.t.kind === 'kw' && BLOCK_STARTS.has(this.t.text)) {
      return this.blockExpr();
    }
    return this.expression();
  }

  private isTupleDecl() {
    let k = 1;
    while (true) {
      const t = this.peek(k);
      if (t.kind !== 'ident') {
        return false;
      }
      const sep = this.peek(k + 1);
      if (sep.kind === 'op' && sep.text === ']') {
        return this.is('=', k + 2);
      }
      if (!(sep.kind === 'op' && sep.text === ',')) {
        return false;
      }
      k += 2;
    }
  }

  private tupleDecl(pos: Pos): Stmt {
    this.next();
    const names = [this.ident()];
    while (this.is(',')) {
      this.next();
      names.push(this.ident());
    }
    this.expect(']');
    this.expect('=');
    return { kind: 'tupledecl', pos, names, value: this.valueOrBlock() };
  }

  private isFunctionDef() {
    let k = 1;
    let depth = 0;
    while (true) {
      const t = this.peek(k);
      if (t.kind === 'eof' || t.kind === 'newline') {
        return false;
      }
      if (t.kind === 'op' && (t.text === '(' || t.text === '[')) {
        depth++;
      }
      if (t.kind === 'op' && (t.text === ')' || t.text === ']')) {
        depth--;
        if (depth === 0) {
          return this.is('=>', k + 1);
        }
      }
      k++;
    }
  }

  private functionDef(): Extract<Stmt, { kind: 'func' }> {
    const pos = this.t.pos;
    const name = this.next().text;
    this.expect('(');
    const params: Param[] = [];
    while (!this.is(')')) {
      const type = this.skipType();
      const p = this.ident();
      let fallback: Expr | null = null;
      if (this.is('=')) {
        this.next();
        fallback = this.expression();
      }
      params.push(type ? { name: p, fallback, type } : { name: p, fallback });
      if (!this.is(')')) {
        this.expect(',');
      }
    }
    this.expect(')');
    this.expect('=>');
    if (this.t.kind === 'newline') {
      return { kind: 'func', pos, name, params, body: this.block() };
    }
    const exprPos = this.t.pos;
    const value = this.valueOrBlock();
    return { kind: 'func', pos, name, params, body: [{ kind: 'expr', pos: exprPos, expr: value }] };
  }

  private isTypedDecl() {
    let k = 0;
    while (this.peek(k).kind === 'ident' && QUALIFIERS.has(this.peek(k).text) && this.peek(k + 1).kind === 'ident') {
      k++;
    }
    const n = this.typeLength(k);
    return n > 0 && this.peek(k + n).kind === 'ident' && this.is('=', k + n + 1);
  }

  private declaration(mode: 'var' | 'varip' | null, pos: Pos): Stmt {
    while (this.t.kind === 'ident' && QUALIFIERS.has(this.t.text) && this.peek(1).kind === 'ident') {
      this.next();
    }
    const type = this.skipType() ?? null;
    const name = this.ident();
    if (!this.is('=')) {
      this.fail(`Expected '=' after '${name}'`);
    }
    this.next();
    return { kind: 'decl', pos, mode, type, name, value: this.valueOrBlock() };
  }

  private blockExpr(): Expr {
    const t = this.next();
    const pos = t.pos;
    if (t.text === 'if') {
      const cond = this.expression();
      const then = this.block();
      let otherwise: Block | null = null;
      if (this.is('else')) {
        const elsePos = this.next().pos;
        if (this.is('if')) {
          const nested = this.blockExpr();
          otherwise = [{ kind: 'expr', pos: elsePos, expr: nested }];
        } else {
          otherwise = this.block();
        }
      }
      return { kind: 'if', pos, cond, then, else: otherwise };
    }
    if (t.text === 'while') {
      const cond = this.expression();
      return { kind: 'while', pos, cond, body: this.block() };
    }
    if (t.text === 'for') {
      if (this.is('[')) {
        this.next();
        const index = this.ident();
        this.expect(',');
        const item = this.ident();
        this.expect(']');
        this.expect('in');
        const iterable = this.expression();
        return { kind: 'forin', pos, index, item, iterable, body: this.block() };
      }
      // A typed loop variable, `for int i = 0 to 9` or `for chart.point p in points`; the type changes nothing.
      this.skipType();
      const name = this.ident();
      if (this.is('in')) {
        this.next();
        const iterable = this.expression();
        return { kind: 'forin', pos, index: null, item: name, iterable, body: this.block() };
      }
      this.expect('=');
      const from = this.expression();
      this.expect('to');
      const to = this.expression();
      let by: Expr | null = null;
      if (this.is('by')) {
        this.next();
        by = this.expression();
      }
      return { kind: 'for', pos, name, from, to, by, body: this.block() };
    }
    const subject = this.t.kind === 'newline' ? null : this.expression();
    if (this.t.kind !== 'newline') {
      this.fail(`Expected end of line after switch but found ${this.describe(this.t)}`);
    }
    this.next();
    if (this.kind() !== 'indent') {
      this.fail('Expected switch cases');
    }
    this.next();
    const cases: SwitchCase[] = [];
    let fallback: Block | null = null;
    while (this.kind() !== 'dedent' && this.kind() !== 'eof') {
      if (this.t.kind === 'newline') {
        this.next();
        continue;
      }
      if (this.is('=>')) {
        this.next();
        fallback = this.caseBody();
        continue;
      }
      const match = this.expression();
      this.expect('=>');
      cases.push({ match, body: this.caseBody() });
    }
    if (this.kind() === 'dedent') {
      this.next();
    }
    return { kind: 'switch', pos, subject, cases, fallback };
  }

  private caseBody(): Block {
    if (this.t.kind === 'newline') {
      return this.block();
    }
    const pos = this.t.pos;
    const t = this.t;
    if (t.kind === 'ident' && this.peek(1).kind === 'op' && ASSIGN_OPS.has(this.peek(1).text)) {
      const name = this.next().text;
      const op = this.next().text as AssignOp;
      return [{ kind: 'assign', pos, name, op, value: this.valueOrBlock() }];
    }
    if (t.kind === 'kw' && (t.text === 'break' || t.text === 'continue')) {
      this.next();
      this.endOfStatement();
      return [{ kind: t.text, pos }];
    }
    const expr = this.valueOrBlock();
    return [{ kind: 'expr', pos, expr }];
  }

  expression(): Expr {
    const cond = this.binary(0);
    if (!this.is('?')) {
      return cond;
    }
    const pos = this.next().pos;
    const then = this.expression();
    this.expect(':');
    const otherwise = this.expression();
    return { kind: 'ternary', pos, cond, then, else: otherwise };
  }

  private binary(level: number): Expr {
    if (level === BINARY.length) {
      return this.unary();
    }
    let left = this.binary(BINARY[level].next);
    while (BINARY[level].ops.some((op) => this.is(op))) {
      const t = this.next();
      const right = this.binary(BINARY[level].next);
      left = { kind: 'binary', pos: t.pos, op: t.text as BinaryOp, left, right };
    }
    return left;
  }

  private unary(): Expr {
    if (this.is('-') || this.is('+') || this.is('not')) {
      const t = this.next();
      return { kind: 'unary', pos: t.pos, op: t.text as '-' | '+' | 'not', expr: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Expr {
    let e = this.primary();
    while (true) {
      if (this.is('(')) {
        const pos = this.next().pos;
        const [args, named] = this.args();
        e = { kind: 'call', pos: e.kind === 'member' || e.kind === 'ident' ? e.pos : pos, callee: e, args, named };
      } else if (this.is('[')) {
        const pos = this.next().pos;
        const index = this.expression();
        this.expect(']');
        e = { kind: 'index', pos, object: e, index };
      } else if (this.is('.')) {
        this.next();
        const t = this.t;
        if (t.kind !== 'ident' && t.kind !== 'kw') {
          this.fail(`Expected a name after '.' but found ${this.describe(t)}`);
        }
        this.next();
        e = { kind: 'member', pos: e.pos, object: e, name: t.text };
        if (this.is('<') && this.isTypeArgs()) {
          const typeArgs = this.typeArgs();
          if (!this.is('(')) {
            this.fail("Expected '(' after type arguments");
          }
          this.next();
          const [args, named] = this.args();
          e = { kind: 'call', pos: e.pos, callee: e, args, named, typeArgs };
        }
      } else {
        return e;
      }
    }
  }

  private isTypeArgs() {
    let k = 1;
    while (true) {
      const t = this.peek(k);
      if (t.kind !== 'ident') {
        return false;
      }
      while (this.is('.', k + 1) && this.peek(k + 2).kind === 'ident') {
        k += 2;
      }
      const sep = this.peek(k + 1);
      if (sep.text === '>') {
        return this.is('(', k + 2);
      }
      if (sep.text !== ',') {
        return false;
      }
      k += 2;
    }
  }

  private typeArgs() {
    this.expect('<');
    const out = [this.typeName()];
    while (this.is(',')) {
      this.next();
      out.push(this.typeName());
    }
    this.expect('>');
    return out;
  }

  // A type, which may be namespaced: `chart.point`.
  private typeName() {
    let name = this.ident();
    while (this.is('.')) {
      this.next();
      name += `.${this.ident()}`;
    }
    return name;
  }

  private args(): [Expr[], NamedArg[]] {
    const args: Expr[] = [];
    const named: NamedArg[] = [];
    while (!this.is(')')) {
      if ((this.t.kind === 'ident' || this.t.kind === 'kw') && this.is('=', 1)) {
        const pos = this.t.pos;
        const name = this.next().text;
        this.next();
        named.push({ name, value: this.expression(), pos });
      } else {
        if (named.length) {
          this.fail('Positional arguments must come before named ones');
        }
        args.push(this.expression());
      }
      if (!this.is(')')) {
        this.expect(',');
      }
    }
    this.next();
    return [args, named];
  }

  private primary(): Expr {
    const t = this.t;
    const pos = t.pos;
    if (t.kind === 'num') {
      this.next();
      return { kind: 'num', pos, value: t.value!, isInt: t.isInt! };
    }
    if (t.kind === 'str') {
      this.next();
      return { kind: 'str', pos, value: t.text };
    }
    if (t.kind === 'color') {
      this.next();
      return { kind: 'color', pos, value: t.text };
    }
    if (t.kind === 'ident') {
      this.next();
      return { kind: 'ident', pos, name: t.text };
    }
    if (t.kind === 'kw') {
      if (t.text === 'true' || t.text === 'false') {
        this.next();
        return { kind: 'bool', pos, value: t.text === 'true' };
      }
      if (t.text === 'na') {
        this.next();
        return this.is('(') ? { kind: 'ident', pos, name: 'na' } : { kind: 'na', pos };
      }
      if (BLOCK_STARTS.has(t.text)) {
        return this.blockExpr();
      }
    }
    if (this.is('(')) {
      this.next();
      const e = this.expression();
      this.expect(')');
      return e;
    }
    if (this.is('[')) {
      this.next();
      const items: Expr[] = [];
      while (!this.is(']')) {
        items.push(this.expression());
        if (!this.is(']')) {
          this.expect(',');
        }
      }
      this.next();
      return { kind: 'tuple', pos, items };
    }
    this.fail(`Unexpected ${this.describe(t)}`);
  }
}

export function parse(source: string): Script {
  const { tokens, comments, version } = lex(source);
  const body = new Parser(tokens).script();
  return { body, comments, version };
}
