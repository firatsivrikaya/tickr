import { parseSymbol, SPREAD_EXCHANGE } from './symbols.ts';

type Op = '+' | '-' | '*' | '/';
export type Node = { k: 'num'; v: number } | { k: 'leg'; i: number } | { k: 'neg'; a: Node } | { k: 'op'; op: Op; a: Node; b: Node };

// A formula over symbols, such as BTCUSDT/ETHUSDT or GOLD*2-SILVER, charted as one symbol.
export interface Spread {
  legs: string[];
  root: Node;
}

const MAX_LEGS = 6;
const NAME = /[A-Z0-9_.!]+(?::[A-Z0-9_.!]+)?/y;
const NUMBER = /^\d+(?:\.\d+)?$/;
const PRECEDENCE: Record<Op, number> = { '+': 1, '-': 1, '*': 2, '/': 2 };

// Parses a formula; legs come back as written, so a search can qualify bare tickers before it becomes an id.
export function parseFormula(text: string): Spread | null {
  const src = text.toUpperCase().replace(/\s+/g, '');
  const legs: string[] = [];
  let pos = 0;
  const peek = () => src[pos];
  const factor = (): Node | null => {
    const c = peek();
    if (c === '-') {
      pos++;
      const a = factor();
      return a && { k: 'neg', a };
    }
    if (c === '(') {
      pos++;
      const inner = expr();
      if (!inner || peek() !== ')') {
        return null;
      }
      pos++;
      return inner;
    }
    NAME.lastIndex = pos;
    const m = NAME.exec(src);
    if (!m) {
      return null;
    }
    pos = NAME.lastIndex;
    if (NUMBER.test(m[0])) {
      return { k: 'num', v: Number(m[0]) };
    }
    let i = legs.indexOf(m[0]);
    if (i < 0) {
      i = legs.push(m[0]) - 1;
    }
    return { k: 'leg', i };
  };
  const binary = (level: number, next: () => Node | null): Node | null => {
    let a = next();
    while (a && PRECEDENCE[peek() as Op] === level) {
      const op = src[pos++] as Op;
      const b = next();
      if (!b) {
        return null;
      }
      a = { k: 'op', op, a, b };
    }
    return a;
  };
  const term = () => binary(2, factor);
  const expr = (): Node | null => binary(1, term);
  const root = expr();
  if (!root || pos !== src.length || legs.length === 0 || legs.length > MAX_LEGS || root.k === 'leg') {
    return null;
  }
  return { legs, root };
}

export function formatFormula({ legs, root }: Spread, name: (leg: string) => string = (l) => l) {
  const show = (n: Node, parent: number, right: boolean): string => {
    if (n.k === 'num') {
      return String(n.v);
    }
    if (n.k === 'leg') {
      return name(legs[n.i]);
    }
    if (n.k === 'neg') {
      return `-${show(n.a, 3, false)}`;
    }
    const p = PRECEDENCE[n.op];
    const text = `${show(n.a, p, false)}${n.op}${show(n.b, p, true)}`;
    return p < parent || (right && p === parent) ? `(${text})` : text;
  };
  return show(root, 0, false);
}

export function evaluate(root: Node, values: readonly number[]): number {
  if (root.k === 'num') {
    return root.v;
  }
  if (root.k === 'leg') {
    return values[root.i];
  }
  if (root.k === 'neg') {
    return -evaluate(root.a, values);
  }
  const a = evaluate(root.a, values);
  const b = evaluate(root.b, values);
  return root.op === '+' ? a + b : root.op === '-' ? a - b : root.op === '*' ? a * b : a / b;
}

export const spreadId = (spread: Spread) => `${SPREAD_EXCHANGE}:${formatFormula(spread)}`;
export const isSpread = (id: string) => parseSymbol(id).market === 'spread';
export const spreadOf = (id: string) => (isSpread(id) ? parseFormula(id.slice(SPREAD_EXCHANGE.length + 1)) : null);
