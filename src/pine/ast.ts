export interface Pos {
  line: number;
  column: number;
}

export type Expr =
  | { kind: 'num'; pos: Pos; value: number; isInt: boolean }
  | { kind: 'str'; pos: Pos; value: string }
  | { kind: 'bool'; pos: Pos; value: boolean }
  | { kind: 'na'; pos: Pos }
  | { kind: 'color'; pos: Pos; value: string }
  | { kind: 'ident'; pos: Pos; name: string }
  | { kind: 'member'; pos: Pos; object: Expr; name: string }
  | { kind: 'call'; pos: Pos; callee: Expr; args: Expr[]; named: NamedArg[]; typeArgs?: string[] }
  | { kind: 'index'; pos: Pos; object: Expr; index: Expr }
  | { kind: 'unary'; pos: Pos; op: '-' | '+' | 'not'; expr: Expr }
  | { kind: 'binary'; pos: Pos; op: BinaryOp; left: Expr; right: Expr }
  | { kind: 'ternary'; pos: Pos; cond: Expr; then: Expr; else: Expr }
  | { kind: 'tuple'; pos: Pos; items: Expr[] }
  | { kind: 'if'; pos: Pos; cond: Expr; then: Block; else: Block | null }
  | { kind: 'for'; pos: Pos; name: string; from: Expr; to: Expr; by: Expr | null; body: Block }
  | { kind: 'forin'; pos: Pos; index: string | null; item: string; iterable: Expr; body: Block }
  | { kind: 'while'; pos: Pos; cond: Expr; body: Block }
  | { kind: 'switch'; pos: Pos; subject: Expr | null; cases: SwitchCase[]; fallback: Block | null }
  // Made by the compiler, never parsed: an already compiled value, such as a method call's receiver.
  | { kind: 'compiled'; pos: Pos; fn: unknown };

export interface NamedArg {
  name: string;
  value: Expr;
  pos: Pos;
}

export interface SwitchCase {
  match: Expr;
  body: Block;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '>' | '<=' | '>=' | 'and' | 'or';

export type AssignOp = ':=' | '+=' | '-=' | '*=' | '/=' | '%=';

export interface Param {
  name: string;
  fallback: Expr | null;
  // The declared type, when the parameter has one: `float`, `array`, or a user-defined type's name.
  type?: string;
}

export interface FieldDef {
  name: string;
  value: Expr | null;
  pos: Pos;
}

export type Stmt =
  | { kind: 'decl'; pos: Pos; mode: 'var' | 'varip' | null; type: string | null; name: string; value: Expr }
  | { kind: 'tupledecl'; pos: Pos; names: string[]; value: Expr }
  | { kind: 'assign'; pos: Pos; name: string; op: AssignOp; value: Expr }
  | { kind: 'expr'; pos: Pos; expr: Expr }
  | { kind: 'func'; pos: Pos; name: string; params: Param[]; body: Block; method?: boolean }
  | { kind: 'type'; pos: Pos; name: string; fields: FieldDef[] }
  | { kind: 'enum'; pos: Pos; name: string; members: FieldDef[] }
  | { kind: 'import'; pos: Pos; library: string; alias: string }
  | { kind: 'fieldassign'; pos: Pos; object: Expr; field: string; op: AssignOp; value: Expr }
  | { kind: 'break'; pos: Pos }
  | { kind: 'continue'; pos: Pos };

export type Block = Stmt[];

export interface Script {
  body: Block;
  version: number;
  comments: string[];
}
