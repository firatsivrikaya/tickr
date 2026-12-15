import type { ConnectionState, LiveBook, OrderBook } from './types.ts';

export interface DepthEvent {
  U: number;
  u: number;
  pu?: number;
  b: [string, string][];
  a: [string, string][];
}

interface Snapshot {
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

export interface BookDeps {
  fetch: (url: string) => Promise<Response>;
  stream: (name: string, onMessage: (e: DepthEvent) => void, onState?: (s: ConnectionState) => void) => () => void;
  rest: string;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

const DEPTH = 1000;
const SAMPLE_MS = 1000;
const RETRY_MS = 5000;

const apply = (side: Map<number, number>, levels: [string, string][]) => {
  for (const [p, q] of levels) {
    const qty = Number(q);
    if (qty === 0) {
      side.delete(Number(p));
    } else {
      side.set(Number(p), qty);
    }
  }
};

// Binance sends at most DEPTH levels a side, so a full side ends where the levels past it are unknown.
function extent(side: [string, string][], open: number) {
  if (side.length < DEPTH) {
    return { edge: open, refreshAt: open };
  }
  const best = Number(side[0][0]);
  const edge = Number(side[side.length - 1][0]);
  return { edge, refreshAt: edge + (best - edge) / 4 };
}

// Kept exact as Binance documents it: a gap in the event ids starts over from a new snapshot.
export function startOrderBook(deps: BookDeps, pair: string, onBook: (book: OrderBook) => void, live?: LiveBook) {
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const stopEvery = deps.clearInterval ?? ((id) => clearInterval(id as ReturnType<typeof setInterval>));
  const book: OrderBook = { bids: new Map(), asks: new Map(), time: 0, low: -Infinity, high: Infinity };
  let refreshBelow = -Infinity;
  let refreshAbove = Infinity;
  let buffered: DepthEvent[] = [];
  let synced = false;
  let last = -1;
  let loading = false;
  let closed = false;
  let offline = false;
  let retry: unknown = null;

  const emit = () => {
    book.time = Date.now();
    onBook(book);
  };

  const resync = () => {
    synced = false;
    if (loading || closed || offline) {
      return;
    }
    cancel(retry);
    loading = true;
    void deps
      .fetch(`${deps.rest}/depth?symbol=${pair}&limit=${DEPTH}`)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json() as Promise<Snapshot>;
      })
      .then(
        (snap) => {
          loading = false;
          if (closed || offline) {
            return;
          }
          // The snapshot must reach at least to the first event buffered, or events in between are lost.
          if (buffered.length && snap.lastUpdateId < buffered[0].U - 1) {
            return resync();
          }
          book.bids = new Map();
          book.asks = new Map();
          apply(book.bids, snap.bids);
          apply(book.asks, snap.asks);
          ({ edge: book.low, refreshAt: refreshBelow } = extent(snap.bids, -Infinity));
          ({ edge: book.high, refreshAt: refreshAbove } = extent(snap.asks, Infinity));
          last = snap.lastUpdateId;
          synced = true;
          const waiting = buffered;
          buffered = [];
          waiting.forEach(onEvent);
          if (live && synced) {
            emit();
          }
        },
        () => {
          loading = false;
          if (!closed) {
            retry = later(resync, RETRY_MS);
            live?.onLost();
          }
        },
      );
  };

  const onEvent = (e: DepthEvent) => {
    if (!synced) {
      buffered.push(e);
      return;
    }
    if (e.u <= last) {
      return;
    }
    const continues = e.pu !== undefined ? e.pu === last || (e.U <= last + 1 && e.u > last) : e.U <= last + 1;
    if (!continues) {
      buffered = [e];
      return resync();
    }
    apply(book.bids, e.b);
    apply(book.asks, e.a);
    last = e.u;
    if (live) {
      emit();
    }
  };

  const unsubscribe = deps.stream(`${pair.toLowerCase()}@depth@100ms`, onEvent, (state) => {
    if (state === 'closed') {
      offline = true;
      synced = false;
      buffered = [];
      live?.onLost();
    } else if (state === 'open' && offline) {
      offline = false;
      resync();
    }
  });
  resync();
  const sampler = every(() => {
    if (!synced) {
      return;
    }
    if (!live) {
      emit();
    }
    let bid = -Infinity;
    let ask = Infinity;
    for (const p of book.bids.keys()) {
      bid = Math.max(bid, p);
    }
    for (const p of book.asks.keys()) {
      ask = Math.min(ask, p);
    }
    if (bid < refreshBelow || ask > refreshAbove) {
      resync();
    }
  }, SAMPLE_MS);

  return () => {
    closed = true;
    cancel(retry);
    stopEvery(sampler);
    unsubscribe();
  };
}
