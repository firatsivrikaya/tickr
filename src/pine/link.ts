import type { Block, Expr, Script, Stmt } from './ast.ts';
import { PineSyntaxError } from './lexer.ts';

// A script that imports libraries carries their sources after its own, each after a line naming it, so the worker
// and the server's alerts compile the same thing from one string. tickr never fetches a library: the user saves its
// source as a script of their own, and an import picks it by the name its library() call gives it.
const MARKER = '//@tickr-library ';

export const libraryName = (source: string) => /^\s*library\(\s*(?:title\s*=\s*)?["']([^"']+)["']/m.exec(source)?.[1] ?? null;

const importedNames = (source: string) => [...source.matchAll(/^\s*import\s+[\w.]+\/(\w+)\/\w+/gm)].map((m) => m[1]);

// The source with the libraries it imports, directly or through another library, appended.
export function bundleLibraries(source: string, libraries: readonly string[]) {
  const byName = new Map(libraries.map((s) => [libraryName(s), s] as const));
  const included = new Map<string, string>();
  const visit = (s: string) => {
    for (const name of importedNames(s)) {
      const lib = byName.get(name);
      if (lib !== undefined && !included.has(name)) {
        included.set(name, lib);
        visit(lib);
      }
    }
  };
  visit(source);
  return [source, ...[...included].map(([name, lib]) => `${MARKER}${name}\n${lib}`)].join('\n');
}

export function splitBundle(source: string) {
  const [main, ...parts] = source.split(new RegExp(`^${MARKER}`, 'm'));
  const libraries = new Map<string, string>();
  for (const part of parts) {
    const end = part.indexOf('\n');
    libraries.set(part.slice(0, end).trim(), part.slice(end + 1));
  }
  return { main, libraries };
}

// Merges each imported library's declarations into the script under `alias::name`, and points the script's
// `alias.name` references at them.
export function link(script: Script, libraries: Map<string, string>, parse: (source: string) => Script, chain: string[] = []): Script {
  const merged: Stmt[] = [];
  const aliases = new Set<string>();
  for (const s of script.body) {
    if (s.kind !== 'import') {
      continue;
    }
    const source = libraries.get(s.library);
    if (source === undefined) {
      throw new PineSyntaxError(
        `Library '${s.library}' isn’t saved in tickr. Copy its source into a new script and save it, then this import uses it`,
        s.pos,
      );
    }
    if (chain.includes(s.library)) {
      throw new PineSyntaxError(`Library '${s.library}' imports itself`, s.pos);
    }
    const lib = link(parse(source), libraries, parse, [...chain, s.library]);
    merged.push(...namespaced(lib.body, `${s.alias}::`));
    aliases.add(s.alias);
  }
  const own = script.body.filter((s) => s.kind !== 'import');
  if (aliases.size > 0) {
    walk(own, { rename: () => null, type: (t) => qualifiedType(t, aliases), member: (o, name) => qualified(o, name, aliases) });
  }
  return { ...script, body: [...merged, ...own] };
}

const qualifiedType = (t: string, aliases: Set<string>) => {
  const dot = t.indexOf('.');
  return dot > 0 && aliases.has(t.slice(0, dot)) ? `${t.slice(0, dot)}::${t.slice(dot + 1)}` : t;
};

const qualified = (object: Expr, name: string, aliases: Set<string>) =>
  object.kind === 'ident' && aliases.has(object.name) ? `${object.name}::${name}` : null;

// A library's functions, types, enums and constants, renamed with the prefix wherever the library refers to them.
// Names a function declares itself (parameters and locals) keep their meaning inside it.
function namespaced(body: Block, prefix: string): Block {
  const kept = body.filter((s) => s.kind === 'func' || s.kind === 'type' || s.kind === 'enum' || s.kind === 'decl' || s.kind === 'tupledecl');
  const top = new Set<string>();
  for (const s of kept) {
    if (s.kind === 'tupledecl') {
      s.names.forEach((n) => top.add(n));
    } else if (s.kind !== 'func' || !s.method) {
      top.add(s.name);
    }
  }
  const rename = (name: string, shadow: Set<string>) => (top.has(name) && !shadow.has(name) ? prefix + name : null);
  walk(kept, { rename, type: (t) => (top.has(t) ? prefix + t : t), member: () => null });
  return kept;
}

interface Renamer {
  // A new name for an identifier, a declared name or an assigned one, or null to keep it.
  rename: (name: string, shadow: Set<string>) => string | null;
  type: (type: string) => string;
  // A plain name to put in place of `object.name`, or null to keep the member access.
  member: (object: Expr, name: string) => string | null;
}

const NONE = new Set<string>();

function walk(node: unknown, r: Renamer, shadow = NONE): void {
  if (Array.isArray(node)) {
    for (const n of node) {
      walk(n, r, shadow);
    }
    return;
  }
  if (!node || typeof node !== 'object') {
    return;
  }
  const n = node as Record<string, unknown> & { kind?: string };
  switch (n.kind) {
    case 'ident':
    case 'decl':
    case 'assign':
    case 'type':
    case 'enum': {
      n.name = r.rename(n.name as string, shadow) ?? n.name;
      break;
    }
    case 'tupledecl':
      n.names = (n.names as string[]).map((x) => r.rename(x, shadow) ?? x);
      break;
    case 'func': {
      const f = node as Extract<Stmt, { kind: 'func' }>;
      if (!f.method) {
        f.name = r.rename(f.name, shadow) ?? f.name;
      }
      for (const p of f.params) {
        p.type = p.type === undefined ? undefined : r.type(p.type);
      }
      const locals = new Set([...shadow, ...f.params.map((p) => p.name)]);
      declared(f.body, locals);
      walk(f.params, r, locals);
      walk(f.body, r, locals);
      return;
    }
    case 'member': {
      const m = node as Extract<Expr, { kind: 'member' }>;
      const name = r.member(m.object, m.name);
      if (name !== null) {
        const ident = n as Record<string, unknown>;
        delete ident.object;
        ident.kind = 'ident';
        ident.name = name;
        return;
      }
      break;
    }
    case 'call': {
      const c = node as Extract<Expr, { kind: 'call' }>;
      c.typeArgs = c.typeArgs?.map(r.type);
      break;
    }
    default:
  }
  if (n.kind === 'decl' && typeof n.type === 'string') {
    n.type = r.type(n.type);
  }
  for (const [key, value] of Object.entries(n)) {
    if (key !== 'pos' && value && typeof value === 'object') {
      walk(value, r, shadow);
    }
  }
}

// Every name a block declares, at any depth: variables, tuple names and loop counters.
function declared(node: unknown, into: Set<string>) {
  if (Array.isArray(node)) {
    for (const n of node) {
      declared(n, into);
    }
    return;
  }
  if (!node || typeof node !== 'object') {
    return;
  }
  const n = node as Record<string, unknown>;
  if (n.kind === 'decl' || n.kind === 'for') {
    into.add(n.name as string);
  } else if (n.kind === 'tupledecl') {
    (n.names as string[]).forEach((x) => into.add(x));
  } else if (n.kind === 'forin') {
    into.add(n.item as string);
    if (typeof n.index === 'string') {
      into.add(n.index);
    }
  }
  for (const [key, value] of Object.entries(n)) {
    if (key !== 'pos' && value && typeof value === 'object') {
      declared(value, into);
    }
  }
}
