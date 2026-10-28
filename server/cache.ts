// Answers kept by key for a while, so repeated and simultaneous asks share one request. A failed one is forgotten at
// once so the next ask tries again; past `size` entries the oldest go first.
export class PromiseCache<T> {
  private readonly entries = new Map<string, { until: number; value: Promise<T> }>();
  private readonly size: number;
  private readonly now: () => number;

  constructor(size: number, now = () => Date.now()) {
    this.size = size;
    this.now = now;
  }

  peek(key: string): Promise<T> | undefined {
    const entry = this.entries.get(key);
    return entry && entry.until > this.now() ? entry.value : undefined;
  }

  drop(key: string) {
    this.entries.delete(key);
  }

  get(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const kept = this.peek(key);
    if (kept) {
      return kept;
    }
    const value = load();
    this.entries.delete(key);
    this.entries.set(key, { until: this.now() + ttl, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) {
        this.entries.delete(key);
      }
    });
    while (this.entries.size > this.size) {
      this.entries.delete(this.entries.keys().next().value!);
    }
    return value;
  }
}
