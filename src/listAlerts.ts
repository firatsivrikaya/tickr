import type { ListAlert } from '../shared/listAlerts';

const API = '/api/list-alerts';

// Watchlist alerts live on tickr's server, which checks them; without it (a static deploy) there are none.
export class ListAlerts {
  list: ListAlert[] = [];
  available = false;
  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  async start() {
    try {
      const res = await fetch(API, { cache: 'no-store' });
      if (!res.ok) {
        return;
      }
      this.list = (await res.json()) as ListAlert[];
      this.available = true;
      this.onChange();
    } catch {}
  }

  async set(next: ListAlert[]) {
    const before = this.list;
    const old = new Map(before.map((a) => [a.id, JSON.stringify(a)]));
    const kept = new Set(next.map((a) => a.id));
    const change = {
      set: next.filter((a) => old.get(a.id) !== JSON.stringify(a)),
      remove: before.filter((a) => !kept.has(a.id)).map((a) => a.id),
    };
    this.list = next;
    this.onChange();
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) });
      if (!res.ok) {
        throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The server answered ${res.status}`);
      }
      this.list = (await res.json()) as ListAlert[];
      this.onChange();
    } catch (e) {
      this.list = before;
      this.onChange();
      throw e;
    }
  }

  follow(lists: { id: string; name: string; symbols: string[] }[]) {
    let changed = false;
    const next = this.list.map((a) => {
      const list = lists.find((l) => l.id === a.listId);
      if (!list || (list.name === a.listName && list.symbols.join() === a.symbols.join())) {
        return a;
      }
      changed = true;
      return { ...a, listName: list.name.slice(0, 60), symbols: [...list.symbols] };
    });
    if (changed) {
      void this.set(next).catch(() => {});
    }
  }
}
