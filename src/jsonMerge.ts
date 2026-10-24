type Json = unknown;

const isObject = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function jsonEqual(a: Json, b: Json): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && jsonEqual(a[k], b[k]));
  }
  return false;
}

// The field that names a list's items (indicators by uid, watchlists by id), when every item has one.
function identity(...lists: Json[][]): 'uid' | 'id' | null {
  for (const key of ['uid', 'id'] as const) {
    if (lists.every((l) => l.every((x) => isObject(x) && typeof x[key] === 'string'))) {
      return key;
    }
  }
  return null;
}

function mergeById(key: 'uid' | 'id', base: Json[], local: Json[], server: Json[]): Json[] {
  const byId = (l: Json[]) => new Map(l.map((x) => [(x as Record<string, string>)[key], x]));
  const b = byId(base);
  const l = byId(local);
  const s = byId(server);
  const reordered = !jsonEqual(
    [...l.keys()].filter((id) => b.has(id)),
    [...b.keys()].filter((id) => l.has(id)),
  );
  const [first, second] = reordered ? [l, s] : [s, l];
  const ids = [...first.keys(), ...[...second.keys()].filter((id) => !first.has(id))];
  const out: Json[] = [];
  for (const id of ids) {
    const was = b.get(id);
    const mine = l.get(id);
    const theirs = s.get(id);
    if (was !== undefined && (mine === undefined || theirs === undefined)) {
      // Removed on one side: gone, unless the other side changed it since, so no edit is lost.
      const other = mine ?? theirs;
      if (other !== undefined && !jsonEqual(other, was)) {
        out.push(other);
      }
      continue;
    }
    out.push(merge3(was, mine, theirs));
  }
  return out;
}

// A three-way merge of a setting changed both here and on another device since `base`: each side's changes carry
// over, field by field and item by item, and where both changed the same field differently this device's wins.
export function merge3(base: Json, local: Json, server: Json): Json {
  if (jsonEqual(local, server) || jsonEqual(server, base)) {
    return local;
  }
  if (jsonEqual(local, base)) {
    return server;
  }
  if (isObject(local) && isObject(server)) {
    const was = isObject(base) ? base : {};
    const out: Record<string, Json> = {};
    for (const k of new Set([...Object.keys(local), ...Object.keys(server)])) {
      const v = merge3(was[k], local[k], server[k]);
      if (v !== undefined) {
        out[k] = v;
      }
    }
    return out;
  }
  if (Array.isArray(local) && Array.isArray(server)) {
    const was = Array.isArray(base) ? base : [];
    const key = identity(was, local, server);
    if (key) {
      return mergeById(key, was, local, server);
    }
    if (local.length === server.length && was.length === local.length) {
      return local.map((x, i) => merge3(was[i], x, server[i]));
    }
  }
  return local;
}
