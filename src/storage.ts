// The browser's storage can be missing, full or blocked; reads then find nothing and writes are dropped.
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

export function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
  written(key);
}
