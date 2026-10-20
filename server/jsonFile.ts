import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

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
      console.warn(`[data] ignoring unreadable ${this.path}: ${e instanceof Error ? e.message : String(e)}`);
      return fallback;
    }
  }

  write(value: T): Promise<void> {
    const data = JSON.stringify(value);
    this.chain = this.chain
      .then(async () => {
        mkdirSync(dirname(this.path), { recursive: true });
        const tmp = `${this.path}.${process.pid}.tmp`;
        await writeFile(tmp, data);
        await rename(tmp, this.path);
      })
      .catch((e: unknown) => console.warn(`[data] could not write ${this.path}: ${e instanceof Error ? e.message : String(e)}`));
    return this.chain;
  }
}
