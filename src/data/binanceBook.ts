import type { OrderBook } from './types.ts';

// A diff depth event: updates U through u, and on futures pu, the u of the event before.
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
  stream: (name: string, onMessage: (e: DepthEvent) => void) => () => void;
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

// A pair's order book kept exact as Binance documents it: the live diff stream is buffered while a snapshot loads,
// events the snapshot already covers are dropped, and a gap in the event ids starts over from a new snapshot. The
// book is handed out every `sampleMs`, and only while it is in sync.
export function startOrderBook(deps: BookDeps, pair: string, onBook: (book: OrderBook) => void, sampleMs = SAMPLE_MS) {
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const stopEvery = deps.clearInterval ?? ((id) => clearInterval(id as ReturnType<typeof setInterval>));
  const book: OrderBook = { bids: new Map(), asks: new Map(), time: 0 };
  let buffered: DepthEvent[] = [];
  let synced = false;
  let last = -1;
  let loading = false;
  let closed = false;
  let retry: unknown = null;

  const resync = () => {
    synced = false;
    if (loading || closed) {
      return;
    }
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
          if (closed) {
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
          last = snap.lastUpdateId;
          synced = true;
          const waiting = buffered;
          buffered = [];
          waiting.forEach(onEvent);
        },
        () => {
          loading = false;
          if (!closed) {
            retry = later(resync, RETRY_MS);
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
  };

  const unsubscribe = deps.stream(`${pair.toLowerCase()}@depth@100ms`, onEvent);
  resync();
  const sampler = every(() => {
    if (synced) {
      book.time = Date.now();
      onBook(book);
    }
  }, sampleMs);

  return () => {
    closed = true;
    cancel(retry);
    stopEvery(sampler);
    unsubscribe();
  };
}
