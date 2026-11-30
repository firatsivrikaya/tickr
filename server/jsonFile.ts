import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { WriteFailure } from '../shared/health.ts';

const pending = new Set<Promise<void>>();
const failures: { failed: number; last: WriteFailure | null } = { failed: 0, last: null };

export const writeFailures = () => ({ ...failures });

export async function flushAll() {
  while (pending.size) {
    await Promise.all(pending);
  }
}

async function syncDir(dir: string) {
  // Makes the rename itself durable. Not every platform can open a directory (Windows can't), and losing this only
  // weakens durability, so a failure is ignored.
  const handle = await open(dir, 'r').catch(() => null);
  await handle?.sync().catch(() => {});
  await handle?.close();
}

export class JsonFile<T> {
  private readonly path: string;
  private readonly mode: number | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(path: string, { secret = false } = {}) {
    this.path = path;
    this.mode = secret ? 0o600 : undefined;
    if (secret && existsSync(path)) {
      chmodSync(path, 0o600);
    }
  }

  read(fallback: T): T {
    if (!existsSync(this.path)) {
      return fallback;
    }
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) as T;
    } catch (e) {
      // Moved aside rather than left in place, where the next write would replace it, so it can be recovered by hand.
      const aside = `${this.path}.corrupt-${Date.now()}`;
      try {
        renameSync(this.path, aside);
        console.error(`[data] ${this.path} is unreadable (${e instanceof Error ? e.message : String(e)}); moved it to ${aside}`);
      } catch {
        console.error(`[data] ${this.path} is unreadable and couldn't be moved aside`);
      }
      return fallback;
    }
  }

  keepCopy(reason: string) {
    const copy = `${this.path}.${reason}-${Date.now()}`;
    try {
      copyFileSync(this.path, copy);
      return `the file as it was is at ${copy}`;
    } catch {
      return `and it couldn't be copied aside`;
    }
  }

  write(value: T): Promise<void> {
    return this.save(value).catch((e: unknown) => console.warn(`[data] could not write ${this.path}: ${e instanceof Error ? e.message : String(e)}`));
  }

  // For a caller about to promise that a change is safe: this one rejects if it isn't.
  save(value: T): Promise<void> {
    const data = JSON.stringify(value);
    const done = this.chain.then(async () => {
        const dir = dirname(this.path);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.path}.${process.pid}.tmp`;
        const file = await open(tmp, 'w', this.mode);
        try {
          await file.writeFile(data);
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(tmp, this.path);
        await syncDir(dir);
      });
    this.chain = done.catch((e: unknown) => {
      failures.failed++;
      failures.last = { file: this.path, at: Date.now(), error: e instanceof Error ? e.message : String(e) };
    });
    const settled = this.chain;
    pending.add(settled);
    void settled.then(() => pending.delete(settled));
    return done;
  }
}
