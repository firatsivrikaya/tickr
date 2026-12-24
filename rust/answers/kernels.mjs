// Writes study/tests/kernels.json: every kernel over 1,300 made-up bars. Before each bar closes the kernel is asked for a
// preview at another price, so a preview that changes state shows. Totals cover every bar, samples say where it went wrong.
import { writeFileSync } from 'node:fs';
import * as K from '../../src/indicators/kernels.ts';
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const cents = (v) => Math.round(v * 100) / 100;
const bars = [];
for (let i = 0, close = 100; i < 1300; i++) {
  const open = close;
  close = cents(open + (random() - 0.5) * 3);
  const high = cents(Math.max(open, close) + random());
  const low = cents(Math.min(open, close) - random());
  bars.push({ time: i * 60000, open, high, low, close, volume: Math.floor(random() * 1000) });
}
const gappy = (c, i) => (i < 3 || i % 97 === 50 ? NaN : c.close);
const live = (c) => ({ ...c, close: c.low, high: c.high + 1 });
const x = (k) => (c, i, commit) => k.step(gappy(c, i), commit);
const bar = (k, read = (v) => v) => (c, i, commit) => read(k.step(c, commit));
const pair = (k) => (c, i, commit) => k.step(c.close, c.volume, commit);
const cross = new K.Cross(), cum = new K.Cum();
const all = {
  sum: x(new K.Sum(20)), sma: x(new K.Sma(20)), ema: x(new K.Ema(20)), rma: x(new K.Rma(14)), wma: x(new K.Wma(20)),
  stdev: x(new K.Stdev(20)), linreg: x(new K.Linreg(20)), linreg_one: x(new K.Linreg(1)), mean_dev: x(new K.MeanDev(20)),
  highest: x(new K.Highest(20)), lowest: x(new K.Lowest(20)), since_highest: x(new K.BarsSinceExtreme(20, 1)),
  since_lowest: x(new K.BarsSinceExtreme(20, -1)), lag: x(new K.Lag(9)), no_lag: x(new K.Lag(0)),
  alma: x(new K.Alma(9, 0.85, 6)), prev: x(new K.Prev()), cum: (c, i, commit) => cum.step(c.volume, commit),
  correlation: pair(new K.Correlation(20)), beta: pair(new K.Beta(20)),
  cross: (c, i, commit) => cross.step(c.close, 100 + c.volume / 500, commit),
  pivot_high: x(new K.Pivot(4, 3, 'high')), pivot_low: x(new K.Pivot(4, 3, 'low')),
  fractal_high: x(new K.Fractal(2, 'high')), fractal_low: x(new K.Fractal(2, 'low')),
  true_range: bar(new K.TrueRange()), true_range_strict: bar(new K.TrueRange('nan')), atr: bar(new K.Atr(14)),
  rsi: x(new K.Rsi(14)), stoch: x(new K.Stoch(14)),
  supertrend_line: bar(new K.SuperTrend(10, 3), (v) => v.line), supertrend_dir: bar(new K.SuperTrend(10, 3), (v) => v.dir),
  psar: bar(new K.Psar(0.02, 0.02, 0.2)),
  dmi_plus: bar(new K.Dmi(14), (v) => v.plus), dmi_minus: bar(new K.Dmi(14), (v) => v.minus), dmi_adx: bar(new K.Dmi(14), (v) => v.adx),
  kama: x(new K.Kama(10, 2, 30)), mcginley: x(new K.McGinley(14)), hma: x(new K.Hma(21)), dema: x(new K.Dema(20)),
  tema: x(new K.Tema(20)), zlema: x(new K.Zlema(20)),
};
for (let type = 0; type < 6; type++) {
  const k = new K.PeriodPivots((t) => Math.floor(t / 3_000_000), type);
  all[`pivots_${type}`] = (c, i, commit) => (k.step(c, commit) ? k.levels.reduce((a, v, j) => (Number.isNaN(v) ? a : a + v * (j + 1)), 0) : NaN);
}
const kernels = Object.fromEntries(Object.entries(all).map(([name, ask]) => {
  const said = { closed: 0, live: 0, blanks: 0, some: [] };
  bars.forEach((c, i) => {
    const l = ask(live(c), i, false), v = ask(c, i, true);
    said.live += Number.isNaN(l) ? 0 : l * ((i % 7) + 1);
    said.closed += Number.isNaN(v) ? 0 : v * ((i % 7) + 1);
    said.blanks += Number.isNaN(l) + Number.isNaN(v);
    if (i % 25 === 0) said.some.push(v);
  });
  return [name, said];
}));
const rows = Object.entries(kernels).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`);
writeFileSync('rust/study/tests/kernels.json', `{"bars":${JSON.stringify(bars.map((c) => [c.open, c.high, c.low, c.close, c.volume]))},\n"kernels":{\n${rows.join(',\n')}\n}}\n`);
console.log(rows.length, 'kernels');
