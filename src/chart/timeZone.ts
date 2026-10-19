import { newYorkOffset } from '../data/sessions.ts';
import type { ExchangeZone } from '../data/types.ts';

export type ZoneId = ExchangeZone | 'local';
export type ZonePreference = 'exchange' | 'local' | 'utc';

export interface TimeZone {
  readonly id: ZoneId;
  // Milliseconds to add to a UTC timestamp to get this zone's wall-clock time, read back with UTC getters.
  offset(t: number): number;
}

const DAY_MS = 86_400_000;

// Offsets only change on the few days a year with a daylight-saving transition. Checking both ends of a UTC day
// tells whether one offset covers all of it, so per-bar callers look it up about once a day instead of
// allocating a Date per bar; only transition days fall back to an exact lookup per call.
function cachedZone(id: ZoneId, compute: (t: number) => number): TimeZone {
  let day = NaN;
  let value = 0;
  let uniform = true;
  return {
    id,
    offset(t) {
      const d = Math.floor(t / DAY_MS);
      if (d !== day) {
        day = d;
        value = compute(d * DAY_MS);
        uniform = value === compute(d * DAY_MS + DAY_MS - 1);
      }
      return uniform ? value : compute(t);
    },
  };
}

export const UTC_ZONE: TimeZone = { id: 'utc', offset: () => 0 };
export const NEW_YORK_ZONE = cachedZone('new-york', newYorkOffset);
export const LOCAL_ZONE = cachedZone('local', (t) => -new Date(t).getTimezoneOffset() * 60_000);

export const zoneById = (id: ZoneId) => (id === 'utc' ? UTC_ZONE : id === 'new-york' ? NEW_YORK_ZONE : LOCAL_ZONE);

// Calendar month (year * 12 + month0) of a day count since 1970-01-01, using Howard Hinnant's civil-from-days
// algorithm so month buckets on the time axis need no Date objects.
export function monthIndex(days: number) {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const month = mp < 10 ? mp + 2 : mp - 10;
  const year = yoe + era * 400 + (month <= 1 ? 1 : 0);
  return year * 12 + month;
}
