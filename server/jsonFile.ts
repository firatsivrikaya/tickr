import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const pending = new Set<Promise<void>>();

// Settles once every write issued so far is on disk, for a clean shutdown.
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
  private chain: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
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

  write(value: T): Promise<void> {
    const data = JSON.stringify(value);
    const done = (this.chain = this.chain
      .then(async () => {
        const dir = dirname(this.path);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.path}.${process.pid}.tmp`;
        const file = await open(tmp, 'w');
        try {
          await file.writeFile(data);
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(tmp, this.path);
        await syncDir(dir);
      })
      .catch((e: unknown) => console.warn(`[data] could not write ${this.path}: ${e instanceof Error ? e.message : String(e)}`)));
    pending.add(done);
    void done.then(() => pending.delete(done));
    return done;
  }
}
