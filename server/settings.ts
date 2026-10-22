import { join } from 'node:path';
import { applySettingsChange, parseSettingsChange, settingsSince, type SettingsChange, type SettingsCopy } from '../shared/settings.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

// Drawings keep images inline, so a device's settings can run to megabytes.
const MAX_BODY = 64 * 1024 * 1024;

export class SettingsStore {
  private copy: SettingsCopy;
  private readonly file: JsonFile<SettingsCopy>;
  private readonly listeners = new Set<(version: number) => void>();

  constructor(dataDir: string) {
    this.file = new JsonFile(join(dataDir, 'settings.json'));
    const saved = this.file.read({ version: 0, entries: {} });
    this.copy = Number.isInteger(saved?.version) && saved.entries && typeof saved.entries === 'object' ? saved : { version: 0, entries: {} };
  }

  get version() {
    return this.copy.version;
  }

  get current() {
    return this.copy;
  }

  // The new copy, or null when the change was made against an older version.
  change(c: SettingsChange): SettingsCopy | null {
    const next = applySettingsChange(this.copy, c);
    if (!next) {
      return null;
    }
    this.copy = next;
    void this.file.write(next);
    for (const listener of this.listeners) {
      listener(next.version);
    }
    return next;
  }

  subscribe(listener: (version: number) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function createSettingsApi(store: SettingsStore): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/settings') {
      return false;
    }
    try {
      if (req.method === 'GET') {
        return sendJson(res, 200, settingsSince(store.current, url.searchParams.get('since')));
      }
      if (req.method === 'PUT') {
        const change = parseSettingsChange(await readJson(req, MAX_BODY));
        if (!change) {
          throw new HttpError(400, 'Invalid settings change');
        }
        const next = store.change(change);
        return next ? sendJson(res, 200, { version: next.version }) : sendJson(res, 409, store.current);
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
