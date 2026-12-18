import type { Block, Expr, Script, Stmt } from './ast.ts';

interface Facts {
  names: Set<string>;
  writes: Set<string>;
  calls: Set<string>;
  // A request for intrabars gives arrays, which a statement left out could change through another name.
  arrays: boolean;
  opaque: boolean;
}

const SECURITY = new Set(['security', 'request.security']);
const LOWER = 'request.security_lower_tf';

// Built-ins that only work with numbers, text and their own call's state. The rest share something between statements:
// arrays, maps, matrices, objects and drawings can be changed through any name for them, and every math.random() draws
// from one sequence.
const isPlain = (name: string) =>
  !name.includes('.') || /^(math|ta|str|color|input|timeframe)\./.test(name) ? !/(^|\.)(random|split)$/.test(name) : false;

const dotted = (e: Expr): string | null => {
  if (e.kind === 'ident') {
    return e.name;
  }
  const head = e.kind === 'member' ? dotted(e.object) : null;
  return head === null ? null : `${head}.${(e as Extract<Expr, { kind: 'member' }>).name}`;
};

function gather(node: unknown, facts: Facts) {
  if (Array.isArray(node)) {
    node.forEach((n) => gather(n, facts));
    return;
  }
  if (!node || typeof node !== 'object') {
    return;
  }
  const n = node as Expr | Stmt;
  switch (n.kind) {
    case 'ident':
      facts.names.add(n.name);
      break;
    case 'decl':
    case 'assign':
      facts.writes.add(n.name);
      break;
    case 'tupledecl':
      n.names.forEach((name) => facts.writes.add(name));
      break;
    case 'fieldassign':
    case 'forin':
      facts.opaque = true;
      break;
    case 'call': {
      const name = dotted(n.callee);
      if (name === null) {
        facts.opaque = true;
      } else {
        facts.calls.add(name);
      }
      break;
    }
    default:
  }
  for (const [key, value] of Object.entries(n)) {
    if (key !== 'pos') {
      gather(value, facts);
    }
  }
}

// The top-level statements a script's request.security() calls depend on, themselves included: all a run on another
// symbol's or timeframe's bars is for. Null when it can't be told, and the whole script has to run. Names are compared
// without regard to scope, which can only keep a statement that wasn't needed.
export function securedStatements(script: Script): Set<Stmt> | null {
  const funcs = new Map<string, Block>();
  for (const s of script.body) {
    if (s.kind === 'func') {
      funcs.set(s.name, [...(funcs.get(s.name) ?? []), s]);
    }
  }
  const all = new Map<Stmt, Facts>();
  for (const s of script.body) {
    if (s.kind === 'func' || s.kind === 'type' || s.kind === 'enum') {
      continue;
    }
    const facts: Facts = { names: new Set(), writes: new Set(), calls: new Set(), arrays: false, opaque: false };
    gather(s, facts);
    // Sets grow while they're walked, so this follows functions called by functions.
    for (const name of facts.calls) {
      gather(funcs.get(name) ?? [], facts);
    }
    facts.arrays = facts.calls.has(LOWER);
    all.set(s, facts);
  }
  const written = new Set([...all.values()].flatMap((f) => [...f.writes]));
  const needed = new Set([...all].filter(([, f]) => f.arrays || [...f.calls].some((name) => SECURITY.has(name))).map(([s]) => s));
  for (const s of needed) {
    const { names, calls, opaque } = all.get(s)!;
    const plain = (name: string) =>
      funcs.has(name) || SECURITY.has(name) || name === LOWER || (isPlain(name) && !(name.includes('.') && written.has(name.split('.')[0])));
    if (opaque || ![...calls].every(plain)) {
      return null;
    }
    for (const [other, facts] of all) {
      if ([...facts.writes].some((name) => names.has(name))) {
        if (facts.arrays && other !== s) {
          return null;
        }
        needed.add(other);
      }
    }
  }
  return needed;
}
