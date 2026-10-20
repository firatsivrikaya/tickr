import type { ListAlert } from '../shared/listAlerts';
import type { WatchlistData } from './store';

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

  // Shows the change at once and undoes it if the server refuses.
  async set(next: ListAlert[]) {
    const before = this.list;
    this.list = next;
    this.onChange();
    try {
      const res = await fetch(API, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) });
      if (!res.ok) {
        throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The server answered ${res.status}.`);
      }
    } catch (e) {
      this.list = before;
      this.onChange();
      throw e;
    }
  }

  // Each alert follows its list: symbols added or removed there are watched or dropped here too.
  follow(lists: WatchlistData[]) {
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
