import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListAlert } from '../shared/listAlerts.ts';
import { ruleFor } from '../src/indicators/rules.ts';
import { ListAlerts } from '../src/listAlerts.ts';
import { createListAlertsApi, ListAlertService } from './listAlerts.ts';

const alert = (id: string, listName = 'Crypto'): ListAlert => ({
  id,
  listId: `list-${id}`,
  listName,
  symbols: ['BINANCE:AAA'],
  rule: ruleFor('sma', { length: 3 }, { kind: 'price' }, 'crosses-above', { kind: 'plot', plot: 0 }),
  interval: '1h',
  active: true,
  created: 0,
});

// The real client against the real handler: what lost data before was the seam between them.
describe('watchlist alerts on two devices', () => {
  let http: Server;
  let service: ListAlertService;

  beforeEach(async () => {
    service = new ListAlertService(mkdtempSync(join(tmpdir(), 'tickr-list-')), () => ({ fetchCandles: async () => [], subscribeCandles: () => () => {} }), () => {});
    const api = createListAlertsApi(service);
    http = createServer((req, res) => void api(req, res));
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const { port } = http.address() as { port: number };
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => real(`http://127.0.0.1:${port}${url}`, init));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await new Promise((r) => http.close(r));
  });

  const device = async () => {
    const lists = new ListAlerts(() => {});
    await lists.start();
    return lists;
  };

  it('keeps an alert added elsewhere when a stale device saves', async () => {
    const stale = await device();
    const other = await device();
    await other.set([alert('theirs')]);
    await stale.set([alert('mine')]);
    expect(service.list().map((a) => a.id).sort()).toEqual(['mine', 'theirs']);
    expect(stale.list.map((a) => a.id).sort()).toEqual(['mine', 'theirs']);
  });

  it('sends a device’s deletion and edit, and nothing it didn’t touch', async () => {
    const one = await device();
    await one.set([alert('a'), alert('b')]);
    const two = await device();
    await one.set([alert('c'), ...one.list]);
    await two.set(two.list.filter((a) => a.id !== 'a').map((a) => ({ ...a, listName: 'Renamed' })));
    expect(service.list().map((a) => [a.id, a.listName]).sort()).toEqual([['b', 'Renamed'], ['c', 'Crypto']]);
  });

  it('puts the list back when the server refuses', async () => {
    const one = await device();
    await expect(one.set([{ ...alert('bad'), interval: '7q' as never }])).rejects.toThrow();
    expect(one.list).toEqual([]);
  });
});
