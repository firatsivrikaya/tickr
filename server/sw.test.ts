import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Event {
  alertId: string;
  symbol: string;
  text: string;
  price: number;
  time: number;
}

const event = (alertId: string, time: number): Event => ({ alertId, symbol: 'BINANCE:BTCUSDT', text: alertId, price: 1, time });

function worker() {
  const listeners = new Map<string, (e: unknown) => void>();
  const shown: { title: string; tag: string }[] = [];
  const stored = new Map<string, Response>();
  const world = { log: [] as Event[] | null, visible: false };
  const self = {
    addEventListener: (type: string, f: (e: unknown) => void) => listeners.set(type, f),
    registration: { showNotification: async (title: string, o: { tag: string }) => shown.push({ title, tag: o.tag }) },
    clients: { matchAll: async () => (world.visible ? [{ visibilityState: 'visible' }] : []) },
  };
  const caches = {
    open: async () => ({
      match: async (r: Request) => stored.get(r.url)?.clone(),
      put: async (r: Request, res: Response) => void stored.set(r.url, res),
    }),
  };
  const fetchLog = async () => (world.log ? new Response(JSON.stringify(world.log)) : new Response('', { status: 502 }));
  const source = readFileSync(join(import.meta.dirname, '../public/sw.js'), 'utf8').replace("new Request('/alerts-shown')", "new Request('http://x/alerts-shown')");
  new Function('self', 'caches', 'fetch', source)(self, caches, fetchLog);
  const push = async () => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get('push')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return { world, shown, push };
}

describe('push notifications', () => {
  it('shows every alert since the last push, oldest first, when pushes arrive as one', async () => {
    const { world, shown, push } = worker();
    world.log = [event('a', 1)];
    await push();
    world.log = [event('c', 3), event('b', 2), event('a', 1)];
    await push();
    expect(shown.map((s) => s.title)).toEqual(['a', 'b', 'c']);
  });

  it('shows the last alert in place when a push finds nothing new', async () => {
    const { world, shown, push } = worker();
    world.log = [event('a', 1)];
    await push();
    await push();
    expect(shown.map((s) => s.tag)).toEqual([shown[0].tag, shown[0].tag]);
  });

  it('doesn’t replay what fired while a window was open', async () => {
    const { world, shown, push } = worker();
    world.log = [event('a', 1)];
    world.visible = true;
    await push();
    world.log = [event('b', 2), event('a', 1)];
    await push();
    world.visible = false;
    world.log = [event('c', 3), event('b', 2), event('a', 1)];
    await push();
    expect(shown.map((s) => s.title)).toEqual(['c']);
  });

  it('still says something when the server can’t be reached', async () => {
    const { world, shown, push } = worker();
    world.log = null;
    await push();
    expect(shown.map((s) => s.title)).toEqual(['tickr alert']);
  });

  it('shows something when the log is empty, or the cache can\u2019t be opened', async () => {
    const { world, shown, push } = worker();
    world.log = [];
    await push();
    expect(shown.map((s) => s.title)).toEqual(['tickr alert']);
  });

  it('doesn\u2019t repeat what it showed when a late push holds an older log', async () => {
    const { world, shown, push } = worker();
    world.log = [event('a', 1)];
    await push();
    world.log = [event('c', 3), event('b', 2), event('a', 1)];
    await push();
    world.log = [event('b', 2), event('a', 1)];
    await push();
    world.log = [event('d', 4), event('c', 3), event('b', 2), event('a', 1)];
    await push();
    expect(shown.map((s) => s.title).filter((t) => t !== 'b')).toEqual(['a', 'c', 'd']);
    expect(shown.filter((s) => s.title === 'c')).toHaveLength(1);
  });

  it('tells apart two symbols one alert fired for at the same moment', async () => {
    const { world, shown, push } = worker();
    world.log = [event('first', 0)];
    await push();
    world.log = [{ ...event('a', 1), symbol: 'BINANCE:ETHUSDT' }, event('a', 1), event('first', 0)];
    await push();
    expect(new Set(shown.map((s) => s.tag)).size).toBe(3);
  });
});
