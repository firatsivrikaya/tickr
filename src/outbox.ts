import { read, write } from './storage';

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function changed<T extends { id: string }>(next: T[], now: T[]) {
  const known = new Map(now.map((t) => [t.id, t]));
  return next.length !== now.length || next.some((t) => !same(t, known.get(t.id)));
}

export class Outbox<T extends { id: string }> {
  items: Record<string, T | null>;

  constructor(
    private readonly key: string,
    private readonly keep: (item: T, held: T | null | undefined) => T = (item) => item,
  ) {
    this.items = read(key) ?? {};
  }

  get size() {
    return Object.keys(this.items).length;
  }

  // Another tab can be holding changes of its own, so what's stored is the outbox, not this tab's copy of it.
  change(change: (items: Record<string, T | null>) => void) {
    this.items = read(this.key) ?? this.items;
    change(this.items);
    write(this.key, this.items);
  }

  clear() {
    this.items = {};
    write(this.key, this.items);
  }

  record(next: T[], now: T[]) {
    const before = new Map(now.map((t) => [t.id, t]));
    this.change((items) => {
      for (const t of next) {
        if (!same(t, before.get(t.id))) {
          items[t.id] = this.keep(t, items[t.id]);
        }
        before.delete(t.id);
      }
      for (const id of before.keys()) {
        items[id] = null;
      }
    });
  }

  // `offer` answers what the server lacks of an item, given what it holds under that id.
  offer(items: T[], theirs: T[], offer: (item: T, held: T | undefined) => T | undefined) {
    const held = new Map(theirs.map((t) => [t.id, t]));
    this.change((outbox) => {
      for (const t of items) {
        const offered = offer(t, held.get(t.id));
        if (offered && !(t.id in outbox)) {
          outbox[t.id] = offered;
        }
      }
    });
  }

  sending() {
    const sent = Object.entries(this.items);
    return { sent, set: sent.flatMap(([, t]) => t ?? []), remove: sent.filter(([, t]) => t === null).map(([id]) => id) };
  }

  settle(sent: [string, T | null][]) {
    this.change((items) => {
      for (const [id, t] of sent) {
        if (same(items[id], t)) {
          delete items[id];
        }
      }
    });
  }

  over(theirs: T[]) {
    const all = new Map(theirs.map((t) => [t.id, t]));
    for (const [id, t] of Object.entries(this.items)) {
      if (t) {
        all.set(id, this.keep(t, all.get(id)));
      } else {
        all.delete(id);
      }
    }
    return [...all.values()];
  }
}
