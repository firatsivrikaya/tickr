import { newId } from './chart/drawings';
import { hashScript } from '../shared/scripts';
import { registerIndicator, unregisterIndicator } from './indicators/registry';
import type { BundledScript } from './pine/bundled.ts';
import type { PineError } from './pine/index.ts';
import { read, write } from './storage';

export interface UserScript {
  id: string;
  name: string;
  source: string;
  updated: number;
}

const KEY = 'tickr:scripts:v1';

export const scriptIndicatorId = (id: string) => `script:${id}`;

function readScripts(): UserScript[] {
  const raw = read<unknown>(KEY);
  return Array.isArray(raw)
    ? raw.filter((s): s is UserScript => typeof s?.id === 'string' && typeof s.name === 'string' && typeof s.source === 'string')
    : [];
}

// The user's Pine-compatible scripts and the community scripts bundled with tickr, each registered as an indicator
// once compiled. The engine and the bundled sources load after startup, never delaying the first chart.
export class ScriptLibrary {
  scripts: UserScript[] = readScripts();
  private bundled: BundledScript[] = [];
  private readonly errors = new Map<string, PineError[]>();
  // What each script runs as: its source with the libraries it imports appended.
  private readonly runnable = new Map<string, string>();
  private readonly libraries = new Set<string>();
  private engine: Promise<typeof import('./pine/index.ts')> | null = null;

  // Compiles a source with the user's saved libraries it imports.
  async compile(source: string) {
    const engine = await (this.engine ??= import('./pine/index.ts'));
    const runnable = engine.bundleLibraries(source, this.scripts.map((s) => s.source).filter((s) => engine.libraryName(s) !== null));
    return { runnable, ...engine.compile(runnable) };
  }

  private ready: Promise<void> | null = null;
  loaded = false;
  // Settles once every script is registered, after ensure() has registered the ones asked for first (`early`).
  all: Promise<void> = new Promise(() => {});
  early: ReadonlySet<string> = new Set();

  // Loads the Pine engine and the bundled scripts, and registers every script as an indicator. Kept out of startup
  // (they are bigger than the rest of the app together), so it runs only once something needs a script. The scripts
  // the charts show (`first`, by indicator id) are registered before it settles; the rest follow. Each compiles in a
  // task of its own, since compiling all 40-odd at once froze the page for ~200 ms on a slow phone.
  ensure(first: ReadonlySet<string> = new Set()) {
    return (this.ready ??= (async () => {
      this.early = first;
      this.bundled = (await import('./pine/bundled.ts')).BUNDLED_SCRIPTS;
      const tasks = [
        ...this.scripts.map((s) => ({ id: scriptIndicatorId(s.id), run: () => this.register(s) })),
        ...this.bundled.map((b) => ({ id: scriptIndicatorId(b.id), run: () => this.registerBundled(b) })),
      ];
      const yieldThen = async (t: (typeof tasks)[number]) => {
        await new Promise((r) => setTimeout(r));
        await t.run();
      };
      for (const t of tasks.filter((t) => first.has(t.id))) {
        await yieldThen(t);
      }
      this.all = (async () => {
        for (const t of tasks.filter((t) => !first.has(t.id))) {
          await yieldThen(t);
        }
        this.loaded = true;
      })();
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

  // The source a script runs as, which alerts send to the server.
  runnableSource(id: string) {
    return this.runnable.get(id) ?? this.sourceOf(id);
  }

  async sourceByHash(hash: string) {
    await this.ensure();
    await this.all;
    return [...this.runnable.values(), ...this.bundled.map((s) => s.source)].find((s) => hashScript(s) === hash);
  }

  isLibrary(id: string) {
    return this.libraries.has(id);
  }

  errorsOf(id: string) {
    return this.errors.get(id) ?? null;
  }

  async save(draft: { id?: string; name: string; source: string }) {
    const script: UserScript = { id: draft.id ?? newId(), name: draft.name, source: draft.source, updated: Date.now() };
    this.scripts = [...this.scripts.filter((s) => s.id !== script.id), script];
    write(KEY, this.scripts);
    await this.register(script);
    if (this.libraries.has(script.id)) {
      await Promise.all(this.scripts.filter((s) => s.id !== script.id).map((s) => this.register(s)));
    }
    return script;
  }

  remove(id: string) {
    const script = this.get(id);
    this.scripts = this.scripts.filter((s) => s.id !== id);
    write(KEY, this.scripts);
    this.errors.delete(id);
    this.runnable.delete(id);
    this.libraries.delete(id);
    unregisterIndicator(scriptIndicatorId(id));
    return script;
  }

  async restore(script: UserScript) {
    if (this.get(script.id)) {
      return;
    }
    this.scripts = [...this.scripts, script];
    write(KEY, this.scripts);
    await this.register(script);
  }

  private async register(script: UserScript) {
    const result = await this.compile(script.source);
    this.runnable.set(script.id, result.runnable);
    if (!result.ok) {
      this.errors.set(script.id, result.errors);
      unregisterIndicator(scriptIndicatorId(script.id));
      return;
    }
    this.errors.delete(script.id);
    if (result.script.library) {
      this.libraries.add(script.id);
      unregisterIndicator(scriptIndicatorId(script.id));
      return;
    }
    this.libraries.delete(script.id);
    const def = result.script.def(scriptIndicatorId(script.id));
    def.name = script.name;
    def.revision = Date.now();
    def.source = result.runnable;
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
