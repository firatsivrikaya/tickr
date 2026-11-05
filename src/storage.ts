import { merge3 } from './jsonMerge';
import { cacheKeys, isHeldByTabs, scopeOf } from './keys';

// What this tab last read or wrote of each setting. Tabs of one browser share its storage, so a setting holding
// something else when this tab saves it was changed by another tab, which this tab's copy in memory doesn't show.
const seen = new Map<string, string | null>();

let stale: (key: string) => void = () => {};

export function onStale(listener: (key: string) => void) {
  stale = listener;
}

// The browser's storage can be missing, full or blocked; reads then find nothing and writes are dropped, with a warning.
export function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    seen.set(key, raw);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

// Another tab's change and this tab's both carry over, field by field, as two devices' do.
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

// Called when a setting can't be saved, once until it next saves: what's on screen won't survive a reload.
export function onWriteFailed(listener: () => void) {
  failed = listener;
}

// A full storage gives up its caches, which are fetched again, before it loses a setting.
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
