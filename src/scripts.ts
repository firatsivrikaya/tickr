import { newId } from './chart/drawings';
import { registerIndicator, unregisterIndicator } from './indicators/registry';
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

// The user's Pine-compatible scripts, each registered as an indicator once compiled. The engine is loaded on first
// use, so people without scripts never download it.
export class ScriptLibrary {
  scripts: UserScript[] = read();
  private readonly errors = new Map<string, PineError[]>();
  private engine: Promise<typeof import('./pine/index.ts')> | null = null;

  async compile(source: string) {
    this.engine ??= import('./pine/index.ts');
    return (await this.engine).compile(source);
  }

  async start() {
    await Promise.all(this.scripts.map((s) => this.register(s)));
  }

  get(id: string) {
    return this.scripts.find((s) => s.id === id);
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
    if (this.get(script.id)) return;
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
    registerIndicator(def);
  }
}
