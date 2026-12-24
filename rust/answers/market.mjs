// Writes market/tests/market.json: today's symbols, formulas, indices, trading hours and bar building.
import { writeFileSync } from 'node:fs';
import { parseSymbol, qualify } from '../../src/data/symbols.ts';
import { evaluate, formatFormula, parseFormula } from '../../src/data/spreadFormula.ts';
import * as X from '../../src/data/indices.ts';
import { resolvePineSymbol } from '../../src/data/pineSymbol.ts';
import * as H from '../../src/data/marketSessions.ts';
import { extendedQuote, headline, marketState } from '../../src/data/marketHours.ts';
import { newYorkTime } from '../../src/data/sessions.ts';
import { resampleRegular, regularBase } from '../../src/data/regularHours.ts';
import { resample } from '../../src/data/resample.ts';
import { TradeAggregator } from '../../src/data/aggregate.ts';
import { FormingBar } from '../../src/data/formingBar.ts';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from '../../src/data/intervals.ts';
const rows = [], add = (...row) => rows.push(row);
const nan = (v) => (v === undefined || Number.isNaN(v) ? null : v);
const flat = (c) => [c.time, c.open, c.high, c.low, c.close, c.volume, nan(c.buyVolume)];
const at = [1798035000000, 1783000000000, 1772953200000, 1793512799000];
const ids = ['BTCUSDT', 'BINANCE:ETHUSDT.P', 'NASDAQ:AAPL', 'INDEX:NOPE', 'SPREAD:NASDAQ:AAPL/NASDAQ:MSFT', 'SPREAD:NASDAQ:AAPL-BINANCE:BTCUSDT*2', 'SPREAD:A', 'INDEX:COT_067651_F_OI', 'INDEX:COT3_13874A_FO_LEV_MONEY_L', 'INDEX:COT4_13874A_FO_X', 'INDEX:COT_067651_G_OI', ...X.INDICES.map((i) => `INDEX:${i.ticker}`)];
for (const id of ids) {
  const s = parseSymbol(id);
  add('symbol', id, [s.exchange, s.ticker, s.market, qualify(id)]);
  add('index', id, [X.indexFred(id), X.cftcCode(id), X.indexSource(id), X.marketZone(id), X.indexHours(id) !== undefined]);
  for (const t of at) add('day', id, t, X.marketDay(id)(t));
}
for (const w of ['ndx', 'us100', 'gold', 'oil', 'faiz', 'S&P', 'tr', 'bist', 'x', '', 'treasury yield', '10', '&', 'us', 'crypto', 'ECB', 'e']) add('search', w, X.searchIndices(w).map((s) => [s.id, s.alias, s.name, s.note]));
for (const t of ['AAPL/MSFT', 'nasdaq:aapl - nasdaq:msft', '(A+B)*2', 'A-(B-C)', 'A/(B*C)', '-A+B', '-(A+B)/2', '1/A', 'A', 'A/', '', 'A+B+C+D+E+F+G', '2+3', 'A*B/C*D', 'A - -B', '(A', 'BTC.D/ETH_1', 'A:B:C', '1.5*A', 'A&B', 'A:', 'A+A', '1.2.3*A', '((((A))))+1', 'A)']) {
  const x = parseFormula(t);
  add('formula', t, x && [formatFormula(x), evaluate(x.root, x.legs.map((_, i) => i + 2)), x.legs]);
}
for (const n of ['NASDAQ:AAPL', 'AAPL', 'SPX', 'TVC:DXY', 'TVC:US10Y', 'CME_MINI:ES1!', 'NASDAQ:NDX', 'NYSE:GOLD', 'TVC:GOLD', 'KRX:KOSPI', 'KOSPI', 'KOSPI200', 'BINANCE:BTCUSDT', 'COINBASE:BTCUSD', 'BINANCE:BTCUSD.P', 'BTCUSDT', 'ETH', 'FX:EURUSD', 'FX_IDC:USDEUR', 'JPYUSD', 'NYSE:JPYUSD', 'FRED:WALCL', 'FRED:NOPE', 'ECONOMICS:USCBBS', 'ECONOMICS:JPCBBS', 'COT:067651_F_OI', 'COT3:13874A_FO_X_L', 'COT:1_F', 'AMEX:SPY', 'NYSEARCA:GLD', 'FOO:BAR', 'AAPL/MSFT', 'FRED:WALCL-FRED:RRPONTSYD', 'ECONOMICS:USCBBS/NASDAQ:AAPL', 'USDEUR*2', 'NOT A TICKER', 'OANDA:XAUUSD', 'CRYPTOCAP:TOTAL2', 'CBOE:VIX', 'BIST:XU100', '-AAPL', '', 'BINANCE:', 'btcusdt.p']) add('pine', n, resolvePineSymbol(n));
const hours = { futures: H.FUTURES_HOURS, forex: H.FOREX_HOURS, equity: H.EQUITY_FUTURES_HOURS, brent: H.BRENT_HOURS };
const list = (s) => [s.nightOpen, s.preOpen, s.open, s.close, s.postClose];
for (const [n, h] of Object.entries(hours)) {
  for (let y = 2010; y < 2032; y++) {
    const s = H.marketSessions(h, Date.UTC(y, 0, 1), Date.UTC(y, 11, 31));
    add('sessions', n, y, [s.length, ...list({ nightOpen: 0, preOpen: 0, open: 0, close: 0, postClose: 0 }).map((_, k) => s.reduce((a, x, i) => a + (list(x)[k] % 1e9) * ((i % 5) + 1), 0))]);
  }
  for (const t of at) add('trading', n, t, [nan(H.sessionDay(h, t)), H.tradingDay(h, t)]);
}
let closed = [];
for (let d = Date.UTC(1997, 0, 1); d < Date.UTC(2035, 0, 1); d += 86400000) if (!H.usStocksTrade(d)) closed.push(d / 86400000);
add('stocks', closed);
for (const t of [1798178400000, 1798182000000, 1798264800000]) add('holiday', t, H.usStockHoliday(t));
const days = ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28'].map((d) => ({ nightOpen: newYorkTime(d, '00:00') - 4 * 3600000, preOpen: newYorkTime(d, '04:00'), open: newYorkTime(d, '09:30'), close: newYorkTime(d, d === '2026-12-24' ? '13:00' : '16:00'), postClose: newYorkTime(d, '20:00') }));
const tick = { symbol: 'NASDAQ:AAPL', price: 105, change: 5, changePct: 5, regularClose: 103 };
for (const n of ['2026-12-22T09:00', '2026-12-23T03:00', '2026-12-23T05:00', '2026-12-23T12:00', '2026-12-23T17:00', '2026-12-23T22:00', '2026-12-25T12:00', '2026-12-26T12:00', '2026-12-30T12:00']) {
  const t = newYorkTime(n.slice(0, 10), n.slice(11)), m = marketState(days, t);
  add('state', t, [m.phase, m.changesAt, m.nextOpen, m.holiday]);
  for (const x of [null, 'overnight', 'pre', 'post']) {
    const e = extendedQuote(days, { ...tick, ...(x && { extended: x }) }, t);
    add('after', t, x, e && [e.label, e.price, e.change, e.changePct]);
  }
}
for (const x of [null, 'none', 'pre', 'overnight', 'post']) { const h = headline(104, x && { ...tick, ...(x !== 'none' && { extended: x }) }); add('headline', x, [h.price, nan(h.changePct)]); }
let s = 3;
const r = () => (s = (s * 48271) % 2147483647) / 2147483647;
const bars = [];
for (let i = 0, p = 100; i < 900; i++) {
  const o = p;
  p = Math.round((o + r() - 0.5) * 100) / 100;
  if (i % 53 !== 7) bars.push({ time: days[0].nightOpen + i * 300000, open: o, high: Math.max(o, p) + 1, low: Math.min(o, p) - 1, close: p, volume: Math.floor(r() * 100), ...(i > 300 && { buyVolume: i }) });
}
for (const i of ['15m', '4h', '1d', '1w', '1M']) for (const z of ['utc', 'new-york']) add('resample', i, z, resample(bars, i, z === 'utc' ? UTC_CALENDAR : NEW_YORK_CALENDAR).map(flat));
for (const ms of [900000, 3600000, 14400000]) add('regular', ms, resampleRegular(bars, ms, days).map((c) => flat(c).slice(0, 6)));
for (const [i, n, o, c] of [['1h', ['1m', '15m', '1h', '1d'], 34200000, 57600000], ['30m', ['1m', '5m', '30m'], 34200000, 46800000], ['4h', ['1m', '1h', '2h'], 0, 86400000], ['7m', ['5m'], 0, 0]]) add('regular base', i, n, o, c, regularBase(i, n, o, c));
for (const i of ['1m', '1h', '1d']) {
  const a = new TradeAggregator(i, { ...bars[0] }), t0 = bars[0].time, steps = [];
  for (const [p, v, dt] of [[101, 5, 1000], [99, 2, 59000], [103, 1, 61000], [98, 4, -5], [97, 3, 3700000], [105, 1, 90000000]]) { const b = a.add(p, v, t0 + dt); steps.push(['trade', p, v, t0 + dt, b && flat(b)]); }
  const h = { time: t0 + 90000000, open: 1, high: 200, low: 0.5, close: 3, volume: 1000 };
  a.resume(h);
  steps.push(['resume', flat(h)]);
  a.resume({ ...h, high: 300 });
  steps.push(['resume', flat({ ...h, high: 300 })], ['trade', 150, 1, h.time + 1, flat(a.add(150, 1, h.time + 1))]);
  add('trades', i, flat(bars[0]), steps);
}
const shown = [], steps = [];
const fb = new FormingBar((c) => shown.push(flat(c)));
fb.schedule = function () { this.onCandle(this.settled && this.next ? this.next : this.bar); };
const B = (t, c) => ({ time: t, open: 10, high: Math.max(12, c), low: 8, close: c, volume: 5 });
for (const e of [['t', 10, 1, 1], ['p', B(0, 11), 999, 5, false], ['t', 13, 500, 6], ['t', 13, 600, 7], ['t', 9, 700, 4], ['t', 14, 1000, 8], ['p', B(0, 12), 999, 7, true], ['t', 15, 1100, 9], ['p', B(1000, 14), 1999, 8, false], ['t', 7, 1500, 10], ['t', 8, 1600, 11], ['p', B(1000, 14), 1999, 10, false]]) {
  shown.length = 0;
  if (e[0] === 'p') { fb.push(...e.slice(1)); steps.push(['push', flat(e[1]), ...e.slice(2), [...shown]]); } else { fb.trade(...e.slice(1)); steps.push(['trade', ...e.slice(1), [...shown]]); }
}
add('forming', steps);
writeFileSync('rust/market/tests/market.json', `{"days":${JSON.stringify(days.map(list))},\n"bars":${JSON.stringify(bars.map(flat))},\n"rows":[\n${rows.map((x) => JSON.stringify(x)).join(',\n')}\n]}\n`);
console.log(rows.length, 'market answers');
