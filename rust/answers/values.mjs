// Writes pine/tests/values.json: today's number formats, colours, timeframes, time zones, sessions and dates in Pine.
import { writeFileSync } from 'node:fs';
import * as V from '../../src/pine/values.ts';
import * as Z from '../../src/pine/zones.ts';
import { bucketOf, bucketStart, parseTimeframe } from '../../src/pine/timeframes.ts';
import { timeframePeriod } from '../../src/pine/lib.ts';
import { newYorkDay, utcDay } from '../../src/data/sessions.ts';
const rows = [], add = (...r) => rows.push(r);
const c32 = (c) => (typeof c === 'string' ? parseInt(c.slice(1).padEnd(8, 'f'), 16) : null);
const nan = (v) => (Number.isNaN(v) ? null : v);
let seed = 3;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const values = [0, 1, -1, 0.5, 1.5, 2.5, -2.5, 0.125, 0.375, 1.005, 1.255, 999.995, 1234.5678, -0.004, 0.0001, 123456, 1234567.891, 9.87654321e9, 1e15, 1e21, 1.5e300, 1 / 3, 2 / 3, 1e-12, -0.0000001, 99.995, 8.345, 0.045, 1e10 + 0.5, 9007199254740993, ...Array.from({ length: 60 }, () => (random() - 0.5) * 10 ** Math.floor(random() * 12 - 3))];
for (const v of values) {
  for (const f of [null, '#', '#.#', '#.##', '0.00', '#.00', '#.0#', '0', '#.########', 'percent', 'volume', 'mintick', 'price', '#.#%', '%', '#,###.##', 'x', '']) add('number', v, f, V.formatNumber(v, f ?? undefined));
  for (const d of [0, 1, 2, 5, 8]) add('fixed', v, d, v.toFixed(d));
}
const colours = ['#2962ff', '#00000000', '#ff980080', '#ffffff', ...Object.values(V.PALETTE)];
for (const c of colours) for (const t of [0, 10, 33, 50, 80, 99.5, 100, 150, -5, NaN]) add('transparency', c32(c), nan(t), c32(V.withTransparency(c, t)));
for (const [n, c] of Object.entries(V.PALETTE)) add('palette', n, c32(c));
for (let i = 0; i < 60; i++) { const [a, b] = [colours[i % colours.length], colours[(i * 7) % colours.length]], [v, lo, hi] = [random() * 12 - 1, Math.floor(random() * 5), Math.floor(random() * 10)]; add('gradient', i % 11 === 0 ? null : v, lo, hi, c32(a), c32(b), c32(V.gradient(i % 11 === 0 ? NaN : v, lo, hi, a, b))); }
const at = [1_798_035_000_000, 1_772_953_199_000, 1_772_953_200_000, 1_793_512_800_000, 951_782_400_123, 0, -86_400_001, ...Array.from({ length: 40 }, () => Math.floor(random() * 2_100_000_000_000))];
for (const t of ['', '1', '60', '240', 'D', '1D', '3D', 'W', '2W', 'M', '3M', '12M', '30S', 's', ' 5 ', 'x', '0', '1H', '-1']) {
  const f = parseTimeframe(t);
  add('timeframe', t, f && f.ms);
  if (f) for (const m of at.slice(0, 14)) for (const z of ['utc', 'new-york']) { const b = bucketOf(f, m, { sessionOf: z === 'utc' ? utcDay : newYorkDay }); add('bucket', t, m, z, [b, bucketStart(f, b)]); }
}
for (const ms of [1000, 30_000, 60_000, 90_000, 3_600_000, 86_400_000, 259_200_000, 604_800_000, 1_209_600_000, 2_592_000_000, 7_776_000_000]) add('period', ms, timeframePeriod(ms));
const zones = ['UTC', 'GMT+3', 'UTC-5:30', 'GMT+0530', 'utc +2', 'America/New_York', 'Europe/Istanbul', 'Europe/London', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney', 'America/Sao_Paulo', 'Asia/Kathmandu', 'Etc/UTC', 'Africa/Casablanca', 'Pacific/Auckland', 'Nowhere/City', 'Europe/Dublin'];
const recent = at.filter((t) => t > 1_200_000_000_000);
for (const z of zones) for (const t of recent) add('offset', z, t, Z.zoneOffset(t, z));
for (const z of zones.slice(0, 11)) for (const t of recent.slice(0, 12)) add('moment', z, t, Z.fromWallClock(t, z));
for (const p of ["yyyy-MM-dd'T'HH:mm:ssZ", 'yy/M/d h:m:s a', 'EEEE, d MMMM yyyy', "EEE dd MMM hh 'o''clock'", 'S SS SSS', 'x yyyyy', "'open", '', 'HH:mm Z']) for (const z of ['UTC', 'America/New_York', 'UTC-5:30']) for (const t of at.slice(0, 9)) add('format', t, p, z, Z.formatTime(t, p, z));
for (const s of ['0930-1600', '0930-1600:23456', '1800-1700:1', '24x7', '0000-0000:7', '0400-0930,1600-2000:23456', '1700-0200', 'bad', '', '2200-0600:246']) for (const z of ['America/New_York', 'UTC']) for (const t of at) add('session', t, s, z, Z.inSession(t, s, z));
for (const d of ['2024-01-31', '2024-01-31T09:30', '2024-01-31T09:30:15.250', '2024-01-31T09:30Z', '2024-01-31T09:30+02:00', '2024-01-31T09:30-0500', '31 Jan 2024', '31 Jan 2024 09:30', '31 Jan 2024 09:30 +0200', 'Jan 31, 2024', 'January 31, 2024 09:30:05', '01 Jan 2020 00:00 +0000', '1/31/2024', '2024/01/31 09:30', '2024-01-31 09:30', '2024-01-31 09:30 +0300', 'Feb 3 2021 5:30 PM', '20 Feb 99', 'nonsense', '', '13/45/2020', '2024-13-01', 'Wed, 31 Jan 2024 10:00 UTC']) add('date', d, nan(Z.parseDate(d)));
writeFileSync('rust/pine/tests/values.json', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
console.log(rows.length, 'values');
