export interface QuietHours {
  from: string;
  to: string;
  zone: string;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MINUTES = 1440;

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

function minuteOf(zone: string, now: number) {
  return minutes(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(now));
}

export function parseQuiet(value: unknown): QuietHours | null {
  const { from, to, zone } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (typeof from !== 'string' || typeof to !== 'string' || typeof zone !== 'string' || !CLOCK.test(from) || !CLOCK.test(to) || from === to) {
    return null;
  }
  try {
    minuteOf(zone, 0);
  } catch {
    return null;
  }
  return { from, to, zone };
}

// Minutes until the quiet ends, or 0 when it isn't quiet.
export function quietLeft(quiet: QuietHours | null, now: number) {
  if (!quiet) {
    return 0;
  }
  const at = minuteOf(quiet.zone, now);
  const since = (at - minutes(quiet.from) + DAY_MINUTES) % DAY_MINUTES;
  const length = (minutes(quiet.to) - minutes(quiet.from) + DAY_MINUTES) % DAY_MINUTES;
  return Math.max(0, length - since);
}
