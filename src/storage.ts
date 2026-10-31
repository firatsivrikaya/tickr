// The browser's storage can be missing, full or blocked; reads then find nothing and writes are dropped, with a warning.
export function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

let written: (key: string) => void = () => {};

// Called after each write, so settings sync can send changes on.
export function onWrite(listener: (key: string) => void) {
  written = listener;
}

let failed: () => void = () => {};
const failing = new Set<string>();

// Called when a setting can't be saved, once until it next saves: what's on screen won't survive a reload.
export function onWriteFailed(listener: () => void) {
  failed = listener;
}

export function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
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
