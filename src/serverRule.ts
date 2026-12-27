// One rule the server keeps and checks, or none.
export class ServerRule<T> {
  rule: T | null = null;
  available = false;
  private readonly onChange: () => void;

  constructor(
    private readonly api: string,
    onChange: () => void,
  ) {
    this.onChange = onChange;
  }

  async start() {
    try {
      const res = await fetch(this.api, { cache: 'no-store' });
      if (!res.ok) {
        return;
      }
      this.rule = (await res.json()) as T | null;
      this.available = true;
      this.onChange();
    } catch {}
  }

  async set(next: T | null) {
    const before = this.rule;
    this.rule = next;
    this.onChange();
    try {
      const res = next
        ? await fetch(this.api, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) })
        : await fetch(this.api, { method: 'DELETE' });
      if (!res.ok) {
        throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The server answered ${res.status}`);
      }
      this.rule = (await res.json()) as T | null;
      this.onChange();
    } catch (e) {
      this.rule = before;
      this.onChange();
      throw e;
    }
  }
}
