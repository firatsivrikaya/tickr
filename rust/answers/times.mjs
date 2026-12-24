// Writes base/tests/times.json: today's bar starts, interval names and New York clock.
import { writeFileSync } from 'node:fs';
import * as I from '../../src/data/intervals.ts';
import { newYorkOffset, newYorkTime } from '../../src/data/sessions.ts';
const rows = [];
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const at = [1_798_035_000_000, 1_772_953_199_000, 1_772_953_200_000, 1_793_512_799_000, 1_793_512_800_000, 1_709_251_199_000, 951_782_400_000, 1_767_225_600_000, 1_767_240_000_000];
for (let i = 0; i < 60; i++) at.push(Math.floor(random() * 2_000_000_000_000));
for (const i of ['5s', '1m', '15m', '45m', '1h', '4h', '7h', '1d', '3d', '1w', '2w', '1M', '3M', '12M', '36h']) {
  for (const t of at) rows.push(['start', i, t, 'utc', I.periodStart(t, i, I.UTC_CALENDAR)], ['start', i, t, 'new-york', I.periodStart(t, i, I.NEW_YORK_CALENDAR)]);
}
for (const t of at) rows.push(['offset', t, newYorkOffset(t)]);
for (const d of ['2026-03-08', '2026-11-01', '2026-12-24', '1999-07-04']) for (const c of ['00:00', '02:30', '09:30', '20:00']) rows.push(['clock', d, c, newYorkTime(d, c)]);
for (const t of ['', ' ', '5', '60', '90', '1440', '4 hours', '1D', '1M', '1mo', '3 w', 'tick', '100t', '120s', '0', '11000', 'x', '5 x', '1.5h', ' 15 min ', 'H', 'm', '-5', '99999999999999999999']) rows.push(['parse', t, I.parseInterval(t)]);
for (const t of ['', '5', '60', '240', 'D', '1D', 'W', '3M', '30S', '60S', '1440', 'x', '0', '7D', '1H']) rows.push(['pine', t, I.pineInterval(t)]);
for (const i of ['1T', '5s', '15m', '1h', '1d', '2w', '1M']) rows.push(['label', i, I.intervalLabel(i)], ['name', i, I.intervalName(i)], ['ms', i, I.intervalMs(i)]);
for (const n of [['1m', '3m', '5m', '15m', '1h', '4h', '1d', '1w', '1M'], ['1m', '1d'], ['1s', '1m', '1h', '3d']]) for (const w of ['5m', '10m', '45m', '2h', '7h', '3d', '1w', '1M', '10s', '1T', '1d']) rows.push(['base', w, n, I.baseInterval(w, n)]);
for (const v of [0, -0, 1, -1.5, 0.1 + 0.2, 1e21, 1.5e300, 1e-6, 1e-7, 123456789012345680000, 5e-324, 2 ** 53]) rows.push(['number', v, String(v)]);
writeFileSync('rust/base/tests/times.json', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
console.log(rows.length, 'times');
