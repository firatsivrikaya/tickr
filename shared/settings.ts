// The browser settings every device shares (watchlists, charts, indicators, drawings, layouts, templates, scripts),
// as the browser stores them: key → stored text. Each change raises the version. A change made against an older
// version is refused with the current copy, for the device to merge its own changes into and send again.
export interface SettingsCopy {
  version: number;
  entries: Record<string, string>;
}

export interface SettingsChange {
  base: number;
  set: Record<string, string>;
  remove: string[];
}

const KEY = /^tickr:[^\u0000-\u001f]{1,300}$/;
const MAX_KEYS = 20_000;

export function parseSettingsChange(body: unknown): SettingsChange | null {
  const c = body as Partial<SettingsChange> | null;
  const set = c?.set;
  const remove = c?.remove;
  if (
    !c ||
    !Number.isInteger(c.base) ||
    !set ||
    typeof set !== 'object' ||
    Array.isArray(set) ||
    !Array.isArray(remove) ||
    Object.keys(set).length + remove.length > MAX_KEYS ||
    !Object.entries(set).every(([k, v]) => KEY.test(k) && typeof v === 'string') ||
    !remove.every((k) => typeof k === 'string' && KEY.test(k))
  ) {
    return null;
  }
  return { base: c.base as number, set, remove };
}

export function applySettingsChange(copy: SettingsCopy, change: SettingsChange): SettingsCopy | null {
  if (change.base !== copy.version) {
    return null;
  }
  const entries = { ...copy.entries, ...change.set };
  for (const key of change.remove) {
    delete entries[key];
  }
  return { version: copy.version + 1, entries };
}

export const settingsSince = (copy: SettingsCopy, since: string | null): Partial<SettingsCopy> & { version: number } =>
  since !== null && Number(since) === copy.version ? { version: copy.version } : copy;
