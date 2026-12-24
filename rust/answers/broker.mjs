// Writes pine/tests/broker.json: random orders, exits, closes, cancels and risk rules played through today's broker.
import { writeFileSync } from 'node:fs';
import { Broker, DEFAULT_STRATEGY } from '../../src/pine/broker.ts';
let seed = 17;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (list) => list[Math.floor(random() * list.length)];
const cents = (v) => Math.round(v * 100) / 100;
const HOUR = 3_600_000;
const nan = (v) => (Number.isFinite(v) ? v : v === Infinity ? 'inf' : null);
const configs = [
  {}, { pyramiding: 3, commissionValue: 0.1 }, { qtyType: 'percent_of_equity', qtyValue: 50, slippage: 3, initialCapital: 10_000 },
  { qtyType: 'cash', qtyValue: 5000, commissionType: 'cash_per_order', commissionValue: 2, processOnClose: true },
  { commissionType: 'cash_per_contract', commissionValue: 0.05, qtyValue: 7, pyramiding: 5, magnify: true },
  { initialCapital: 500, qtyValue: 5, magnify: true, processOnClose: true, pyramiding: 2 },
];
const risks = [null, null, ['allowEntryIn', 1], ['maxPositionSize', 9], ['maxDrawdown', { value: 6, percent: true }], ['maxIntradayLoss', { value: 25, percent: false }], ['maxIntradayFilledOrders', 3], ['maxConsLossDays', 2]];
const games = [];
for (let g = 0; g < 48; g++) {
  const config = { ...DEFAULT_STRATEGY, ...configs[g % configs.length] }, b = new Broker(config), risk = risks[Math.floor(g / 6) % risks.length];
  const bars = [];
  let price = 100;
  for (let i = 0; i < 160; i++) {
    const open = cents(price + (random() - 0.5)), close = cents(open + (random() - 0.5) * 4);
    const c = { time: i * HOUR, open, high: cents(Math.max(open, close) + random() * 2), low: cents(Math.min(open, close) - random() * 2), close, volume: 1 };
    price = close;
    const inner = [];
    if (config.magnify && i % 7 !== 3) for (let k = 0, p = open; k < 4; k++) { const o = p; p = cents(p + (random() - 0.5) * 3); inner.push({ time: c.time + k * HOUR / 4, open: o, high: cents(Math.max(o, p) + random()), low: cents(Math.min(o, p) - random()), close: p, volume: 1 }); }
    b.openBar(c, i, 0.01, Math.floor(c.time / 86_400_000), inner);
    const fills = b.fills.length;
    const acts = [];
    if (i === 0 && risk) { b.risk[risk[0]] = risk[1]; acts.push(['risk', risk[0], risk[1].value ?? risk[1], !!risk[1].percent]); }
    const near = (d) => (random() < 0.5 ? NaN : cents(close + (random() - 0.5) * d));
    if (random() < 0.3) { const a = [pick(['L', 'S', 'M']), pick([1, -1]), random() < 0.6 ? NaN : Math.ceil(random() * 5), random() < 0.6 ? NaN : near(4), random() < 0.7 ? NaN : near(4), pick(['', '', 'note']), random() < 0.2]; b.entry(...a); acts.push(['enter', ...a.map((v) => (typeof v === 'number' ? nan(v) : v))]); }
    if (random() < 0.25) { const x = { id: pick(['X', 'Y']), fromEntry: pick(['', 'L', 'S']), qtyPercent: pick([100, 100, 50]), profit: pick([NaN, 150]), loss: pick([NaN, 120]), limit: random() < 0.7 ? NaN : near(6), stop: random() < 0.7 ? NaN : near(6), trailPrice: random() < 0.8 ? NaN : near(3), trailPoints: pick([NaN, 80]), trailOffset: pick([NaN, 60, 0]), comment: pick(['', 'out']) }; b.exit({ ...x }); acts.push(['exit', ...Object.values(x).map((v) => (typeof v === 'number' ? nan(v) : v))]); }
    if (random() < 0.06) { const a = [pick(['L', 'S', null]), pick(['', 'bye'])]; b.close(...a); acts.push(['close', ...a]); }
    if (random() < 0.04) { const a = pick(['L', 'X', null]); b.cancel(a); acts.push(['cancel', a]); }
    b.closeBar(c);
    const flat = (x) => [x.time, x.open, x.high, x.low, x.close];
    bars.push([flat(c), inner.map(flat), acts, b.fills.map((f) => [nan(f.price), f.direction, f.text]), fills, [b.positionSize, nan(b.positionAvgPrice), b.equity, b.openProfit]]);
  }
  const r = b.report();
  const trade = (t) => [t.entryId, t.entryComment, t.direction, t.qty, t.entryBar, t.entryTime, t.entryPrice, t.commission, ...(t.exitId === undefined ? [] : [t.exitId, t.exitComment, t.exitBar, t.exitTime, t.exitPrice, t.profit])];
  games.push({ config, bars, trades: r.trades.map(trade), open: r.open.map(trade), metrics: Object.values(r.metrics).map(nan), magnified: r.magnifiedFrom ?? null });
}
writeFileSync('rust/pine/tests/broker.json', `[\n${games.map((g) => JSON.stringify(g)).join(',\n')}\n]\n`);
console.log(games.length, 'games,', games.reduce((n, g) => n + g.trades.length, 0), 'trades');
