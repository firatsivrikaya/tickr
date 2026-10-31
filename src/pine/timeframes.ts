import type { ComputeContext } from '../indicators/registry.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;

export interface Timeframe {
  unit: 'S' | 'm' | 'D' | 'W' | 'M';
  count: number;
  // Nominal length; months count as 30 days.
  ms: number;
}

// A Pine timeframe string: "30S", "15", "240", "D", "3D", "W", "M", "12M". The empty string (the chart's own) gives null.
export function parseTimeframe(tf: string): Timeframe | null {
  const m = /^(\d*)([SDWM]?)$/.exec(tf.trim().toUpperCase());
  if (!m || (m[1] === '' && m[2] === '')) {
    return null;
  }
  const count = m[1] === '' ? 1 : Number(m[1]);
  if (!(count > 0)) {
    return null;
  }
  const unit = (m[2] || 'm') as Timeframe['unit'];
  const size = { S: 1000, m: MINUTE, D: DAY, W: 7 * DAY, M: 30 * DAY }[unit];
  return { unit, count, ms: count * size };
}

export const sameTimeframe = (a: Timeframe, b: Timeframe) => a.unit === b.unit && a.count === b.count;

// Which bar of the timeframe a moment falls in. Intraday bars are counted from the epoch in UTC; days, weeks and
// months follow the market's trading days, weeks starting on Monday.
export function bucketOf(tf: Timeframe, t: number, ctx: ComputeContext): number {
  if (tf.unit === 'S' || tf.unit === 'm') {
    return Math.floor(t / tf.ms);
  }
  const day = ctx.sessionOf(t);
  if (tf.unit === 'D') {
    return Math.floor(day / tf.count);
  }
  if (tf.unit === 'W') {
    return Math.floor((day + 3) / (7 * tf.count));
  }
  const d = new Date(day * DAY);
  return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / tf.count);
}

// When a bar of the timeframe starts, by the same count as bucketOf.
export function bucketStart(tf: Timeframe, bucket: number) {
  if (tf.unit === 'S' || tf.unit === 'm') {
    return bucket * tf.ms;
  }
  if (tf.unit === 'D') {
    return bucket * tf.count * DAY;
  }
  if (tf.unit === 'W') {
    return (bucket * 7 * tf.count - 3) * DAY;
  }
  const months = bucket * tf.count;
  return Date.UTC(Math.floor(months / 12), months % 12);
}

// When a bar of the timeframe ends, where that is fixed; days, weeks and months end with the market's sessions.
export const bucketEnd = (tf: Timeframe, bucket: number) => (tf.unit === 'S' || tf.unit === 'm' ? (bucket + 1) * tf.ms : null);
