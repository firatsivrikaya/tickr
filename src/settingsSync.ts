import { serverStream } from './data/serverStream';
import { merge3 } from './jsonMerge';
import { isHeldByTabs, isSynced, KEYS } from './keys';
import { onStale, onWrite } from './storage';

// Each device keeps a fingerprint of every setting as of its last sync, to tell its own changes (including a restore)
// from another device's, and the setting's text then, so a setting changed on both sides merges field by field.
// Another device's changes take effect on a reload, since the app reads its settings once at start.

const API = '/api/settings';
const SEND_DELAY = 1500;
// Settings longer than this (drawings with images) aren't kept for merging; changed on both sides, this device's wins.
const MAX_BASE = 256 * 1024;

interface SyncState {
  // The server's version that the fingerprints describe.
  version: number;
  hashes: Record<string, string>;
}

interface ServerCopy {
  version: number;
  entries?: Record<string, string>;
}

export interface SyncResult {
  pending: boolean;
}

function mergeText(base: string, local: string, server: string): string | null {
  try {
    return JSON.stringify(merge3(JSON.parse(base), JSON.parse(local), JSON.parse(server)));
  } catch {
    return null;
  }
}

// FNV-1a with the length: enough to notice a changed setting, and cheap on megabytes of drawings.
export function fingerprint(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  }
  return `${(h >>> 0).toString(36)}.${text.length}`;
}

// On a first sync the server's copy wins, so a new device doesn't replace a setup with its defaults; afterwards each
// side's changes carry over, this device's winning a tie.
export function plan(
  local: Map<string, string>,
  state: SyncState | null,
  entries: Record<string, string> | undefined,
  bases: Record<string, string> = {},
) {
  const set: Record<string, string> = {};
  const remove: string[] = [];
  const take: Record<string, string | null> = {};
  if (!state) {
    for (const [key, value] of local) {
      if (!entries || !(key in entries)) {
        set[key] = value;
      }
    }
  } else {
    for (const [key, value] of local) {
      if (state.hashes[key] !== fingerprint(value)) {
        set[key] = value;
      }
    }
    for (const key of Object.keys(state.hashes)) {
      if (!local.has(key)) {
        remove.push(key);
      }
    }
  }
  if (entries) {
    for (const [key, value] of Object.entries(entries)) {
      const base = bases[key];
      if (key in set && base !== undefined && value !== base && value !== set[key]) {
        const merged = mergeText(base, set[key], value);
        if (merged !== null) {
          set[key] = merged;
          if (merged !== local.get(key)) {
            take[key] = merged;
          }
        }
      } else if (!(key in set) && !remove.includes(key) && local.get(key) !== value) {
        take[key] = value;
      }
    }
    for (const key of local.keys()) {
      if (!(key in entries) && !(key in set) && state && key in state.hashes) {
        take[key] = null;
      }
    }
  }
  return { set, remove, take };
}

export interface SyncHandlers {
  pending(): void;
  unsaved?(count: number): void;
}

export class SettingsSync {
  private running: Promise<SyncResult> = Promise.resolve({ pending: false });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listening = false;
  private prompted = false;

  constructor(
    private readonly storage: Storage,
    private readonly handlers: SyncHandlers,
    private readonly reload: () => void = () => location.reload(),
  ) {}

  get available() {
    return this.listening;
  }

  // Off, this device's changes wait for save(); other devices' changes still come in.
  get autosave() {
    return this.storage.getItem(KEYS.autosave) !== '0';
  }

  setAutosave(on: boolean) {
    try {
      this.storage.setItem(KEYS.autosave, on ? '1' : '0');
    } catch {}
    if (on) {
      void this.save();
    } else {
      this.report();
    }
  }

  async save() {
    this.settle(await this.sync(false, true), false);
    this.report();
  }

  async start() {
    onWrite((key) => {
      if (isSynced(key)) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => (this.autosave ? void this.save() : this.report()), SEND_DELAY);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        void this.catchUp();
      }
    });
    // Another tab of this browser changed a setting this tab holds in memory.
    window.addEventListener('storage', (e) => {
      if (e.key && isHeldByTabs(e.key)) {
        this.settle({ pending: true }, document.hidden);
      }
    });
    onStale(() => this.settle({ pending: true }, document.hidden));
    this.settle(await this.sync(true, this.autosave), true);
    this.report();
  }

  async applyAndReload() {
    if ((await this.sync(true, this.autosave)).pending) {
      this.reload();
    }
  }

  // A page that isn't being looked at reloads unnoticed; one in use asks first.
  private async catchUp() {
    const hidden = document.hidden;
    this.settle(await this.sync(hidden, this.autosave), hidden);
  }

  private settle(result: SyncResult, applied: boolean) {
    if (!result.pending) {
      return;
    }
    if (applied) {
      this.reload();
    } else if (!this.prompted) {
      this.prompted = true;
      this.handlers.pending();
    }
  }

  private report() {
    if (this.listening) {
      this.handlers.unsaved?.(this.autosave ? 0 : this.unsaved());
    }
  }

  private unsaved() {
    const state = this.state();
    const local = this.local();
    if (!state) {
      return local.size;
    }
    let n = Object.keys(state.hashes).filter((key) => !local.has(key)).length;
    for (const [key, value] of local) {
      if (state.hashes[key] !== fingerprint(value)) {
        n++;
      }
    }
    return n;
  }

  private listen() {
    if (this.listening) {
      return;
    }
    this.listening = true;
    serverStream.wantSettings();
    serverStream.on('settings', (data: { version: number }) => {
      if (data.version !== this.state()?.version) {
        void this.catchUp();
      }
    });
  }

  private sync(apply: boolean, send: boolean): Promise<SyncResult> {
    this.running = this.running.then(() => this.round(apply, send, 3)).catch(() => ({ pending: false }));
    return this.running;
  }

  private async round(apply: boolean, send: boolean, tries: number): Promise<SyncResult> {
    const known = this.state();
    const res = await fetch(`${API}?since=${known?.version ?? -1}`, { cache: 'no-store' }).catch(() => null);
    const server = res?.ok ? ((await res.json().catch(() => null)) as ServerCopy | null) : null;
    if (!server || !Number.isInteger(server.version)) {
      return { pending: false };
    }
    // Versions only rise, so one behind this device means the server lost its settings. What's missing there wasn't
    // deleted by another device, so this counts as a first sync and fills the server back in.
    const state = known && server.version < known.version ? null : known;
    this.listen();
    const local = this.local();
    const bases = this.bases();
    const { set, remove, take } = plan(local, state, this.shared(server.entries), bases);
    for (const key of Object.keys(server.entries ?? {})) {
      if (!isSynced(key) && !remove.includes(key)) {
        remove.push(key);
      }
    }
    const changed = Object.keys(set).length + remove.length > 0;
    let version = server.version;
    if (send && changed) {
      const put = await fetch(API, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: server.version, set, remove }),
      });
      if (put.status === 409 && tries > 1) {
        return this.round(apply, send, tries - 1);
      }
      if (!put.ok) {
        return { pending: false };
      }
      version = ((await put.json()) as { version: number }).version;
    }
    const taking = Object.keys(take).length > 0;
    if (taking && apply) {
      for (const [key, value] of Object.entries(take)) {
        if (value === null) {
          this.storage.removeItem(key);
          local.delete(key);
        } else {
          this.storage.setItem(key, value);
          local.set(key, value);
        }
      }
    }
    // Changes left for later keep the version they came after, so the next sync fetches them again.
    const deferred = taking && !apply;
    const next = deferred ? (state?.version ?? -1) : version;
    const hashes: Record<string, string> = Object.fromEntries([...local].map(([key, value]) => [key, fingerprint(value)]));
    // Settings not sent keep the fingerprint of what the server holds, so they still count as changed here.
    if (!send) {
      const held = !deferred && server.entries;
      for (const key of [...Object.keys(set), ...remove]) {
        const before = held ? (key in held ? fingerprint(held[key]) : undefined) : state?.hashes[key];
        if (before === undefined) {
          delete hashes[key];
        } else {
          hashes[key] = before;
        }
      }
    }
    this.saveState({ version: next, hashes });
    if (!deferred) {
      this.saveBases(local, new Set(send ? [] : [...Object.keys(set), ...remove]), server.entries, bases);
    }
    return { pending: taking };
  }

  private local() {
    const out = new Map<string, string>();
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key && isSynced(key)) {
        out.set(key, this.storage.getItem(key) ?? '');
      }
    }
    return out;
  }

  // What the server holds that no device shares any more is taken by none and removed by the next send.
  private shared(entries: Record<string, string> | undefined) {
    return entries && Object.fromEntries(Object.entries(entries).filter(([key]) => isSynced(key)));
  }

  private state(): SyncState | null {
    try {
      const s = JSON.parse(this.storage.getItem(KEYS.syncState) ?? 'null') as SyncState | null;
      return s && Number.isInteger(s.version) && s.hashes && typeof s.hashes === 'object' ? s : null;
    } catch {
      return null;
    }
  }

  private bases(): Record<string, string> {
    try {
      const b = JSON.parse(this.storage.getItem(KEYS.syncBase) ?? '{}') as Record<string, string>;
      return b && typeof b === 'object' ? b : {};
    } catch {
      return {};
    }
  }

  private saveBases(
    local: Map<string, string>,
    unsent: Set<string>,
    held: Record<string, string> | undefined,
    old: Record<string, string>,
  ) {
    const out: Record<string, string> = {};
    for (const [key, value] of local) {
      const base = unsent.has(key) ? (held?.[key] ?? old[key]) : value;
      if (base !== undefined && base.length <= MAX_BASE) {
        out[key] = base;
      }
    }
    try {
      this.storage.setItem(KEYS.syncBase, JSON.stringify(out));
    } catch {}
  }

  private saveState(state: SyncState) {
    try {
      this.storage.setItem(KEYS.syncState, JSON.stringify(state));
    } catch {}
  }
}
