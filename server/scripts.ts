import { join } from 'node:path';
import { hashScript, MAX_SCRIPT_LENGTH } from '../shared/scripts.ts';
import type { IndicatorDef } from '../src/indicators/registry.ts';
import { compile } from '../src/pine/index.ts';
import { HttpError } from './http.ts';
import { JsonFile } from './jsonFile.ts';

// Sources of the user scripts that alerts run, keyed by hash. Only scripts some alert still uses are kept.
export class ScriptStore {
  private readonly file: JsonFile<Record<string, string>>;
  private sources: Record<string, string>;
  private readonly defs = new Map<string, IndicatorDef | null>();

  constructor(dataDir: string) {
    this.file = new JsonFile(join(dataDir, 'scripts.json'));
    this.sources = this.file.read({});
  }

  has(hash: string) {
    return Object.hasOwn(this.sources, hash);
  }

  add(hash: string, source: unknown) {
    if (typeof source !== 'string' || source.length === 0 || source.length > MAX_SCRIPT_LENGTH) {
      throw new HttpError(400, 'Invalid script');
    }
    if (hashScript(source) !== hash) {
      throw new HttpError(400, "The script doesn't match its hash");
    }
    const result = compile(source);
    if (!result.ok) {
      throw new HttpError(422, `The script doesn't compile: ${result.errors[0].message}`);
    }
    if (this.has(hash)) {
      return;
    }
    this.sources = { ...this.sources, [hash]: source };
    void this.file.write(this.sources);
  }

  def(hash: string, id: string) {
    if (!this.has(hash)) {
      return undefined;
    }
    let def = this.defs.get(hash);
    if (def === undefined) {
      const result = compile(this.sources[hash]);
      def = result.ok ? result.script.def(id) : null;
      this.defs.set(hash, def);
    }
    return def ?? undefined;
  }

  keepOnly(hashes: Set<string>) {
    const unused = Object.keys(this.sources).filter((h) => !hashes.has(h));
    if (unused.length === 0) {
      return;
    }
    this.sources = Object.fromEntries(Object.entries(this.sources).filter(([h]) => hashes.has(h)));
    for (const h of unused) {
      this.defs.delete(h);
    }
    void this.file.write(this.sources);
  }

  flush() {
    return this.file.write(this.sources);
  }
}
