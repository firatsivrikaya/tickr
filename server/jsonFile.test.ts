import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushAll, JsonFile, writeFailures } from './jsonFile.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tickr-json-'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('JsonFile', () => {
  it('writes in order and leaves no temporary files', async () => {
    const file = new JsonFile<number[]>(join(dir, 'a.json'));
    void file.write([1]);
    void file.write([1, 2]);
    await flushAll();
    expect(JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8'))).toEqual([1, 2]);
    expect(readdirSync(dir)).toEqual(['a.json']);
  });

  it('moves an unreadable file aside instead of letting the next write replace it', async () => {
    const path = join(dir, 'alerts.json');
    writeFileSync(path, '[{"id":"a"');
    const file = new JsonFile<unknown[]>(path);
    expect(file.read([])).toEqual([]);
    await file.write([]);
    const aside = readdirSync(dir).find((f) => f.startsWith('alerts.json.corrupt-'));
    expect(aside).toBeDefined();
    expect(readFileSync(join(dir, aside!), 'utf8')).toBe('[{"id":"a"');
    expect(readFileSync(path, 'utf8')).toBe('[]');
  });

  it('counts a write that could not be made, with the file and the reason', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeFileSync(join(dir, 'blocker'), '');
    const path = join(dir, 'blocker', 'state.json');
    const before = writeFailures().failed;
    await new JsonFile<number>(path).write(1);
    const after = writeFailures();
    expect(after.failed).toBe(before + 1);
    expect(after.last?.file).toBe(path);
    expect(after.last?.error).toBeTruthy();
  });

  it('flushAll waits for writes issued while it waits', async () => {
    const a = new JsonFile<number>(join(dir, 'a.json'));
    const b = new JsonFile<number>(join(dir, 'b.json'));
    void a.write(1).then(() => b.write(2));
    await flushAll();
    expect(readFileSync(join(dir, 'b.json'), 'utf8')).toBe('2');
  });

  it('ends on the last of many quick writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-order-'));
    const path = join(dir, 'x.json');
    const file = new JsonFile<{ n: number; pad: string }>(path);
    for (let n = 0; n < 40; n++) {
      void file.write({ n, pad: 'x'.repeat(40 - n) });
    }
    await flushAll();
    expect(JSON.parse(readFileSync(path, 'utf8')).n).toBe(39);
  });

  it('keeps a secret file readable by its owner alone, tightening one saved before', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-secret-'));
    const path = join(dir, 'keys.json');
    writeFileSync(path, '{}', { mode: 0o644 });
    const file = new JsonFile<{ key: string }>(path, { secret: true });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await file.write({ key: 'x' });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
