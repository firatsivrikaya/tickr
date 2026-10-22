import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushAll } from './jsonFile.ts';
import { createSettingsApi, SettingsStore } from './settings.ts';

let dir: string;
let server: Server;
let base: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tickr-settings-'));
  const api = createSettingsApi(new SettingsStore(dir));
  server = createServer((req, res) => void api(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/settings`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  await flushAll();
  rmSync(dir, { recursive: true, force: true });
});

const put = (body: unknown) => fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('settings API', () => {
  it('applies changes in order, refuses one made against an older version, and keeps them across a restart', async () => {
    expect(await (await fetch(base)).json()).toEqual({ version: 0, entries: {} });
    expect(await (await put({ base: 0, set: { 'tickr:a': '1', 'tickr:b': '2' }, remove: [] })).json()).toEqual({ version: 1 });
    expect(await (await put({ base: 1, set: {}, remove: ['tickr:a'] })).json()).toEqual({ version: 2 });
    const stale = await put({ base: 1, set: { 'tickr:c': '3' }, remove: [] });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ version: 2, entries: { 'tickr:b': '2' } });
    expect(await (await fetch(`${base}?since=2`)).json()).toEqual({ version: 2 });
    await flushAll();
    expect(new SettingsStore(dir).current).toEqual({ version: 2, entries: { 'tickr:b': '2' } });
  });

  it('accepts only tickr settings as text', async () => {
    for (const body of [
      { base: 0, set: { other: '1' }, remove: [] },
      { base: 0, set: { 'tickr:a': 1 }, remove: [] },
      { base: 0, set: { 'tickr:a\n': '1' }, remove: [] },
      { base: 0, set: {}, remove: ['x'] },
      { base: '0', set: {}, remove: [] },
      { set: {}, remove: [] },
    ]) {
      expect((await put(body)).status).toBe(400);
    }
  });
});
