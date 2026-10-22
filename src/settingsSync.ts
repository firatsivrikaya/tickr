import { serverStream } from './data/serverStream';
import { onWrite } from './storage';

// Keeps the browser's settings (everything under tickr:, as backups hold) the same on every device through tickr's
// server. Each device remembers a fingerprint of every setting as of its last sync, so it can tell what it changed
// itself, including through a restore, from what another device changed. Another device's changes take effect on a
// reload: the app reads its settings once at start, and would otherwise write its older copy back.

const API = '/api/settings';
const PREFIX = 'tickr:';
// Outside the prefix, so it is neither synced nor backed up.
const STATE_KEY = 'tickr-sync';
// The server owns alerts; these are the browser's copies of them.
const LOCAL_ONLY = new Set(['tickr:alerts:v1', 'tickr:alert-log:v1', 'tickr:alerts:migrated']);
const SEND_DELAY = 1500;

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
  // Another device's changes, waiting for a reload to take effect.
  pending: boolean;
}

const synced = (key: string) => key.startsWith(PREFIX) && !LOCAL_ONLY.has(key);

// FNV-1a with the length: enough to notice a changed setting, and cheap on megabytes of drawings.
export function fingerprint(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  }
  return `${(h >>> 0).toString(36)}.${text.length}`;
}

// What to send and what to take, given this device's settings, its state at the last sync (none on its first), and
// the server's entries when they changed since then. On a first sync the server's copy wins, so a new device doesn't
// replace a setup with its defaults; afterwards each side's changes carry over, this device's winning a tie.
export function plan(local: Map<string, string>, state: SyncState | null, entries: Record<string, string> | undefined) {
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
      if (!(key in set) && !remove.includes(key) && local.get(key) !== value) {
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

export class SettingsSync {
  private running: Promise<SyncResult> = Promise.resolve({ pending: false });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listening = false;
  private prompted = false;

  constructor(
    private readonly storage: Storage,
    private readonly onPending: () => void,
    private readonly reload: () => void = () => location.reload(),
  ) {}

  // Syncs, and reloads when another device's changes came in. Without tickr's server it does nothing until the server
  // answers on a later save or visit.
  async start() {
    onWrite((key) => {
      if (synced(key)) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.sync(false).then((r) => this.settle(r, false)), SEND_DELAY);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        void this.catchUp();
      }
    });
    this.settle(await this.sync(true), true);
  }

  // Takes another device's changes now and reloads, as the prompt offers.
  async applyAndReload() {
    if ((await this.sync(true)).pending) {
      this.reload();
    }
  }

  // A page that isn't being looked at reloads unnoticed; one in use asks first.
  private async catchUp() {
    const hidden = document.hidden;
    this.settle(await this.sync(hidden), hidden);
  }

  private settle(result: SyncResult, applied: boolean) {
    if (!result.pending) {
      return;
    }
    if (applied) {
      this.reload();
    } else if (!this.prompted) {
      this.prompted = true;
      this.onPending();
    }
  }

  // Another device's change arrives as a new version on the shared stream.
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

  private sync(apply: boolean): Promise<SyncResult> {
    this.running = this.running.then(() => this.round(apply, 3)).catch(() => ({ pending: false }));
    return this.running;
  }

  private async round(apply: boolean, tries: number): Promise<SyncResult> {
    const state = this.state();
    const res = await fetch(`${API}?since=${state?.version ?? -1}`, { cache: 'no-store' }).catch(() => null);
    const server = res?.ok ? ((await res.json().catch(() => null)) as ServerCopy | null) : null;
    if (!server || !Number.isInteger(server.version)) {
      return { pending: false };
    }
    this.listen();
    const local = this.local();
    const { set, remove, take } = plan(local, state, server.entries);
    let version = server.version;
    if (Object.keys(set).length || remove.length) {
      const put = await fetch(API, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: server.version, set, remove }),
      });
      if (put.status === 409 && tries > 1) {
        return this.round(apply, tries - 1);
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
    const hashes = Object.fromEntries([...local].map(([key, value]) => [key, fingerprint(value)]));
    this.save({ version: taking && !apply ? (state?.version ?? -1) : version, hashes });
    return { pending: taking };
  }

  private local() {
    const out = new Map<string, string>();
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key && synced(key)) {
        out.set(key, this.storage.getItem(key) ?? '');
      }
    }
    return out;
  }

  private state(): SyncState | null {
    try {
      const s = JSON.parse(this.storage.getItem(STATE_KEY) ?? 'null') as SyncState | null;
      return s && Number.isInteger(s.version) && s.hashes && typeof s.hashes === 'object' ? s : null;
    } catch {
      return null;
    }
  }

  private save(state: SyncState) {
    try {
      this.storage.setItem(STATE_KEY, JSON.stringify(state));
    } catch {}
  }
}
