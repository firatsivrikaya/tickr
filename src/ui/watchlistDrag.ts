import type { WatchlistData } from '../store';
import { FLAGGED, type Watchlist } from './watchlist';

export type Drag = { list: string } | { symbol: string; from: string };
interface DropTarget {
  listId: string;
  el: HTMLElement;
  before?: { symbol: string; after: boolean };
}

// Follows one drag, from its start in the watchlist to wherever it ends.
export function followDrag(watchlist: Watchlist, drag: Drag) {
  const { container } = watchlist;
  const over = new AbortController();
  const listen = (type: 'dragover' | 'dragleave' | 'drop' | 'dragend', handle: (e: DragEvent) => void) =>
    container.addEventListener(type, handle, { signal: over.signal });
  listen('dragover', (e) => {
    if ('list' in drag) {
      const target = listTarget(drag.list, e);
      markDrop(container, target && { listId: target.id, el: target.el, before: { symbol: '', after: target.after } });
      if (target) {
        e.preventDefault();
      }
      return;
    }
    const target = symbolTarget(watchlist, drag.from, e);
    markDrop(container, target);
    if (target && e.dataTransfer) {
      e.preventDefault();
      e.dataTransfer.dropEffect = copying(e, target, drag.from) ? 'copy' : 'move';
    }
  });
  listen('dragleave', (e) => {
    if (!container.contains(e.relatedTarget as Node | null)) {
      markDrop(container, null);
    }
  });
  listen('drop', (e) => {
    if ('list' in drag) {
      const target = listTarget(drag.list, e);
      if (target) {
        e.preventDefault();
        placeList(watchlist, drag.list, target.id, target.after);
      }
      return;
    }
    const target = symbolTarget(watchlist, drag.from, e);
    if (target) {
      e.preventDefault();
      transfer(watchlist, drag.symbol, drag.from, target.listId, copying(e, target, drag.from), target.before);
    }
  });
  // Dropping on a chart ends the drag outside the list, and the row dragged may be gone by then.
  for (const type of ['dragend', 'drop'] as const) {
    window.addEventListener(
      type,
      () => {
        over.abort();
        markDrop(container, null);
      },
      { signal: over.signal },
    );
  }
}

function listTarget(dragged: string, e: DragEvent) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-list]');
  const id = el?.dataset.list;
  if (!el || !id) {
    return null;
  }
  const box = el.getBoundingClientRect();
  const after = e.clientY > box.top + Math.min(box.height, 60) / 2;
  return id === dragged ? null : { id, el, after };
}

function placeList(watchlist: Watchlist, id: string, targetId: string, after: boolean) {
  const list = watchlist.listOf(id);
  const rest = watchlist.lists.filter((l) => l !== list);
  const at = rest.findIndex((l) => l.id === targetId);
  if (!list || at < 0) {
    return;
  }
  rest.splice(at + (after ? 1 : 0), 0, list);
  watchlist.lists = rest;
  watchlist.changed();
}

const copying = (e: DragEvent, target: DropTarget, from: string) => target.listId !== from && (e.ctrlKey || e.altKey || e.metaKey);

function symbolTarget(watchlist: Watchlist, from: string, e: DragEvent): DropTarget | null {
  const el = e.target as HTMLElement;
  const section = el.closest<HTMLElement>('[data-list]');
  const listId = section?.dataset.list;
  if (!section || !listId) {
    return null;
  }
  const li = el.closest<HTMLElement>('li[data-symbol]');
  if (li && !watchlist.sort) {
    const box = li.getBoundingClientRect();
    return { listId, el: li, before: { symbol: li.dataset.symbol!, after: e.clientY > box.top + box.height / 2 } };
  }
  return listId === from ? null : { listId, el: section };
}

function markDrop(container: HTMLElement, target: DropTarget | null) {
  for (const el of container.querySelectorAll('.drop-before, .drop-after, .drop-into')) {
    el.classList.remove('drop-before', 'drop-after', 'drop-into');
  }
  target?.el.classList.add(target.before ? (target.before.after ? 'drop-after' : 'drop-before') : 'drop-into');
}

export function transfer(watchlist: Watchlist, symbol: string, fromId: string, toId: string, copy: boolean, before?: DropTarget['before']) {
  if (toId === FLAGGED) {
    return watchlist.setFlag(symbol, watchlist.flags[symbol] ?? watchlist.lastFlag);
  }
  const from: WatchlistData | undefined = watchlist.listOf(fromId);
  const to = watchlist.listOf(toId);
  if (!from || !to || before?.symbol === symbol) {
    return;
  }
  if (fromId !== toId && !copy && fromId !== FLAGGED) {
    from.symbols = from.symbols.filter((s) => s !== symbol);
  }
  const symbols = to.symbols.filter((s) => s !== symbol);
  const at = before ? symbols.indexOf(before.symbol) + (before.after ? 1 : 0) : symbols.length;
  symbols.splice(at < 0 ? symbols.length : at, 0, symbol);
  to.symbols = symbols;
  if (to.collapsed && fromId !== toId) {
    to.collapsed = false;
  }
  watchlist.use(to.id);
  watchlist.changed();
}
