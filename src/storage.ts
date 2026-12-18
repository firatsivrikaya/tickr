import { merge3 } from './jsonMerge';
import { cacheKeys, isHeldByTabs, scopeOf } from './keys';

const seen = new Map<string, string | null>();

let stale: (key: string) => void = () => {};

export function onStale(listener: (key: string) => void) {
  stale = listener;
}

export function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    seen.set(key, raw);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function withOtherTabs(key: string, text: string) {
  if (!isHeldByTabs(key) || !seen.has(key)) {
    return text;
  }
  const was = seen.get(key) ?? null;
  const now = localStorage.getItem(key);
  if (now === was || now === null || was === null) {
    return text;
  }
  stale(key);
  try {
    return JSON.stringify(merge3(JSON.parse(was), JSON.parse(text), JSON.parse(now)));
  } catch {
    return text;
  }
}

let written: (key: string) => void = () => {};

export function onWrite(listener: (key: string) => void) {
  written = listener;
}

let failed: () => void = () => {};
const failing = new Set<string>();

export function onWriteFailed(listener: () => void) {
  failed = listener;
}

function store(key: string, text: string) {
  try {
    localStorage.setItem(key, text);
  } catch (e) {
    if (scopeOf(key) === 'cache') {
      throw e;
    }
    for (const cached of cacheKeys()) {
      localStorage.removeItem(cached);
    }
    localStorage.setItem(key, text);
  }
}

export function write(key: string, value: unknown) {
  try {
    const text = withOtherTabs(key, JSON.stringify(value));
    if (seen.get(key) === text) {
      return;
    }
    store(key, text);
    seen.set(key, text);
  } catch {
    if (!failing.has(key)) {
      failing.add(key);
      failed();
    }
    return;
  }
  failing.delete(key);
  written(key);
}
