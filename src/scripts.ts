import { newId } from './chart/drawings';
import { hashScript } from '../shared/scripts';
import { registerIndicator, unregisterIndicator } from './indicators/registry';
import type { BundledScript } from './pine/bundled.ts';
import type { PineError } from './pine/index.ts';

export interface UserScript {
  id: string;
  name: string;
  source: string;
  updated: number;
}

const KEY = 'tickr:scripts:v1';

export const scriptIndicatorId = (id: string) => `script:${id}`;

function read(): UserScript[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter((s): s is UserScript => typeof s?.id === 'string' && typeof s.name === 'string' && typeof s.source === 'string')
      : [];
  } catch {
    return [];
  }
}

function write(scripts: UserScript[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(scripts));
  } catch {}
}

// The user's Pine-compatible scripts and the community scripts bundled with tickr, each registered as an indicator
// once compiled. The engine and the bundled sources load after startup, never delaying the first chart.
export class ScriptLibrary {
  scripts: UserScript[] = read();
  private bundled: BundledScript[] = [];
  private readonly errors = new Map<string, PineError[]>();
  private engine: Promise<typeof import('./pine/index.ts')> | null = null;

  async compile(source: string) {
    this.engine ??= import('./pine/index.ts');
    return (await this.engine).compile(source);
  }

  private ready: Promise<void> | null = null;
  loaded = false;

  // Loads the Pine engine and the bundled scripts, and registers every script as an indicator. Kept out of startup
  // (they are bigger than the rest of the app together), so it runs only once something needs a script.
  ensure() {
    return (this.ready ??= (async () => {
      this.bundled = (await import('./pine/bundled.ts')).BUNDLED_SCRIPTS;
      await Promise.all([...this.scripts.map((s) => this.register(s)), ...this.bundled.map((b) => this.registerBundled(b))]);
      this.loaded = true;
    })().catch((e: unknown) => {
      this.ready = null;
      throw e;
    }));
  }

  get(id: string) {
    return this.scripts.find((s) => s.id === id);
  }

  sourceOf(id: string) {
    return (this.get(id) ?? this.bundled.find((b) => b.id === id))?.source;
  }

  async sourceByHash(hash: string) {
    await this.ensure();
    return [...this.scripts, ...this.bundled].find((s) => hashScript(s.source) === hash)?.source;
  }

  errorsOf(id: string) {
    return this.errors.get(id) ?? null;
  }

  async save(draft: { id?: string; name: string; source: string }) {
    const script: UserScript = { id: draft.id ?? newId(), name: draft.name, source: draft.source, updated: Date.now() };
    this.scripts = [...this.scripts.filter((s) => s.id !== script.id), script];
    write(this.scripts);
    await this.register(script);
    return script;
  }

  remove(id: string) {
    const script = this.get(id);
    this.scripts = this.scripts.filter((s) => s.id !== id);
    write(this.scripts);
    this.errors.delete(id);
    unregisterIndicator(scriptIndicatorId(id));
    return script;
  }

  async restore(script: UserScript) {
    if (this.get(script.id)) {
      return;
    }
    this.scripts = [...this.scripts, script];
    write(this.scripts);
    await this.register(script);
  }

  private async register(script: UserScript) {
    const result = await this.compile(script.source);
    if (!result.ok) {
      this.errors.set(script.id, result.errors);
      unregisterIndicator(scriptIndicatorId(script.id));
      return;
    }
    this.errors.delete(script.id);
    const def = result.script.def(scriptIndicatorId(script.id));
    def.name = script.name;
    def.revision = script.updated;
    def.source = script.source;
    registerIndicator(def);
  }

  private async registerBundled(script: BundledScript) {
    const result = await this.compile(script.source);
    if (!result.ok) {
      return;
    }
    const def = result.script.def(scriptIndicatorId(script.id));
    const short = result.script.shortTitle ?? result.script.title;
    const label = def.label;
    def.name = script.name;
    def.author = script.author;
    def.about = script.about;
    def.group = script.group;
    def.source = script.source;
    // The legend uses tickr's name for the script in place of the script's own short title.
    def.label = (p) => (script.legend ?? script.name) + label(p).slice(short.length);
    registerIndicator(def);
  }
}
