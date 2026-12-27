// Writes shared/tests/shared.json: today's alerts, paper trading, portfolio, trade changes and settings on made-up accounts.
import { writeFileSync } from 'node:fs';
import * as A from '../ts/shared/alerts.ts';
import * as P from '../ts/shared/paper.ts';
import * as F from '../ts/shared/portfolio.ts';
import { applyTradeChange, parseTradeChange } from '../ts/shared/trades.ts';
import * as S from '../ts/shared/strategy.ts';
import * as J from '../ts/src/journal.ts';
import { applySettingsChange, parseSettingsChange } from '../ts/shared/settings.ts';
import { describePortfolioAlert, dollars, parsePortfolioAlert, signedDollars } from '../ts/shared/portfolioAlert.ts';
import { hashScript } from '../ts/shared/scripts.ts';
const rows = [], add = (...r) => rows.push(r);
let seed = 11;
const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(r() * a.length)];
const plain = (v) => JSON.parse(JSON.stringify(v));
const nan = (v) => (v === undefined || Number.isNaN(v) ? null : v);

const base = { id: 'a1', symbol: 'NASDAQ:AAPL', condition: 'cross', price: 100, repeat: false, active: true, created: 5 };
const line = { t1: 0, p1: 100, t2: 1000, p2: 110, reach: 'ray', label: 'Trend line' };
const study = { id: 'rsi', params: { length: 14 }, label: 'RSI 14', series: ['RSI', 'Signal'], subject: 0, target: -1, value: 70.5, interval: '1h', onClose: true };
const good = [base, { ...base, message: 'hi', fired: 9, expires: 99, price: 123.456789 }, { ...base, line }, { ...base, price: 0.000012345678 }, { ...base, price: 1234567.891 },
  { ...base, condition: 'enterChannel', line: { ...line, offset: 5, log: true, hours: 'regular', daily: true, drawingId: 'd', part: 'x:1' } }, { ...base, condition: 'crossUp', price: 0, study }, { ...base, study: { ...study, subject: -1, target: 1 } },
  { ...base, study: { ...study, subject: 0, target: 1, value: undefined, interval: '15m' } }, { ...base, study: { ...study, id: 'script:ab1', script: '0123456789abcdef', texts: { src: 'close' } } }, { ...base, study: { ...study, label: 'MACD 12', series: ['Hist', 'MACD'], subject: 1, value: 0 } },
  { ...base, also: [{ condition: 'above', price: 90 }, { condition: 'below', price: 1, study }, { condition: 'cross', price: 1, line }] }, { ...base, study, also: [{ condition: 'above', price: 90 }] }, { ...base, symbol: 'SPREAD:NASDAQ:AAPL/NASDAQ:MSFT' }];
const bad = [null, 4, {}, { ...base, id: '' }, { ...base, id: 'x'.repeat(65) }, { ...base, symbol: 'aapl' }, { ...base, price: 0 }, { ...base, condition: 'toString' }, { ...base, condition: 'enterChannel' }, { ...base, condition: 'enterChannel', line }, { ...base, line: { ...line, label: 'a<b' } }, { ...base, line: { ...line, reach: 'x' } }, { ...base, line: { ...line, hours: 'no' } }, { ...base, line, study }, { ...base, study: { ...study, subject: 5 } }, { ...base, study: { ...study, subject: -1 } }, { ...base, study: { ...study, interval: '0m' } }, { ...base, study: { ...study, params: { 'a b': 1 } } }, { ...base, study: { ...study, params: [] } }, { ...base, study: { ...study, series: [] } }, { ...base, study: { ...study, value: undefined } }, { ...base, study: { ...study, id: 'RSI' } }, { ...base, study: { ...study, script: 'xyz' } }, { ...base, also: [] }, { ...base, also: [{}] }, { ...base, message: 'x'.repeat(501) }, { ...base, message: 'ü'.repeat(500) }, { ...base, expires: 'x' }, { ...base, repeat: 1 }];
for (const a of [...good, ...bad].map(plain)) add('alert', a, A.isAlert(a) ? a : null);
for (const a of good.map(plain)) for (const l of ['101.50', '99']) add('describe', a, l, A.describeAlert(a, 'AAPL', l));
for (const s of ['Close <b>', '', 'a  b   c', `${'x'.repeat(39)} yz`, '−5%', ' (σ) ']) add('study text', s, A.studyText(s));
for (const s of ['', 'plot(close)', 'ığü 😀\n']) add('hash', s, hashScript(s));
const sessions = [[100, 200], [300, 350], [600, 700]], clocks = [null, false, true];
const clockOf = (c) => (c === null ? A.CONTINUOUS : A.sessionClock(sessions.map(([start, end]) => ({ start, end })), c));
for (const c of clocks) for (const reach of ['segment', 'ray', 'extended']) for (const log of [false, true]) for (const t of [20, 150, 250, 330, 650, 900]) { const l = { ...line, t1: 120, t2: 340, reach, log }; add('level', l, c, t, nan(A.lineLevel(l, t, clockOf(c), 3))); }
for (const condition of Object.keys(A.CONDITIONS)) for (const l of [undefined, { ...line, offset: 6 }]) for (let i = 0; i < 12; i++) { const term = plain({ condition, price: 104, line: l }), [p, c] = [0, 1].map((k) => ({ time: 100 + k * 100 + i, close: Math.round((98 + r() * 14) * 10) / 10 })); if (A.isAlert({ ...base, ...term })) add('bars', term, p, c, A.barTriggered(term, p, c, A.CONTINUOUS)); }
const watch = [{ ...base, id: 'up', condition: 'crossUp', repeat: true }, { ...base, id: 'line', line }, { ...base, id: 'in', condition: 'enterChannel', line: { ...line, offset: 4 } }, { ...base, id: 'out', condition: 'exitChannel', line: { ...line, offset: 4 }, repeat: true }, { ...base, id: 'both', condition: 'above', also: [{ condition: 'below', price: 103 }] }, { ...base, id: 'old', condition: 'above', price: 1, expires: 150000 }, { ...base, id: 'study', study }, { ...base, id: 'else', symbol: 'NYSE:KO', condition: 'above', price: 1 }].map(plain);
const first = plain(watch), got = [], prices = [];
const engine = new A.AlertEngine((a, p, n, l) => { got.push([a.id, l]); Object.assign(a, A.fireAlert(a, p, n, '', String).alert); });
for (let i = 0, p = 98; i < 60; i++) { p = Math.round((p + r() * 6 - 2.8) * 100) / 100; got.length = 0; engine.check(watch, 'NASDAQ:AAPL', p, i * 17000); prices.push([p, i * 17000, plain(got)]); }
add('watch', first, prices);

const syms = ['NASDAQ:AAPL', 'BINANCE:BTCUSDT'], acct = P.newAccount(100000, 1), last = {}, steps = [];
let made = 0;
const told = (f) => { try { return f(); } catch (e) { if (!(e instanceof P.PaperError)) throw e; return { refused: e.message }; } };
for (let i = 0; i < 900; i++) {
  const symbol = pick(syms), k = r(), was = last[symbol] ?? (symbol === syms[0] ? 100 : 5000);
  if (k < 0.5) { const p = Math.round(was * (1 + (r() - 0.5) * 0.04) * 100) / 100; last[symbol] = p; const out = P.onPrice(acct, symbol, p, i, () => `n${++made}`); steps.push(['price', symbol, p, plain([out.fills, out.moved])]); }
  else if (k < 0.85) {
    const side = pick(['buy', 'sell']), d = side === 'buy' ? 1 : -1, type = pick(['market', 'limit', 'stop', 'trailing']), o = { symbol, side, type, qty: Math.round((r() * 60000 / was) * 1000) / 1000 };
    if (type === 'limit' || type === 'stop') o.price = Math.round(was * (1 + (r() - 0.5) * 0.03) * 100) / 100;
    if (type === 'trailing') o.trail = Math.round(was * r() * 2) / 100;
    if (r() < 0.4) o.takeProfit = Math.round(was * (1 + d * 0.02 * (r() < 0.1 ? -1 : 1)) * 100) / 100;
    if (r() < 0.4) o.stopLoss = Math.round(was * (1 - d * 0.02) * 100) / 100;
    if (r() < 0.15) o.reduceOnly = true;
    steps.push(['place', o, `o${i}`, plain(told(() => P.placeOrder(acct, P.validateOrder(o), `o${i}`, i, (s) => last[s])))]);
  } else if (acct.orders.length && k < 0.95) { const o = pick(acct.orders), to = Math.round(was * (1 + (r() - 0.5) * 0.05) * 100) / 100; steps.push(['move', o.id, to, plain(told(() => P.modifyOrder(acct, o.id, to, (s) => last[s])))]); }
  else if (acct.orders.length) { const o = pick(acct.orders); P.cancelOrder(acct, o.id); steps.push(['cancel', o.id, null]); }
  if (i % 25 === 0) steps.push(['standing', [P.equity(acct, (s) => last[s]), P.buyingPower(acct, (s) => last[s])]], ['account', plain(acct)]);
}
add('paper', steps);
const messy = plain(acct);
messy.orders.push({ symbol: 'x' }, { ...messy.orders[0], id: '' }, null); messy.positions.push({ symbol: 'NASDAQ:A', qty: 0, avgPrice: 1 }, null); messy.fills.push({}, null);
for (const a of [acct, messy, null, {}, { ...acct, version: 2 }, { ...acct, cash: 'x' }].map(plain)) add('account', a, plain(P.sanitizeAccount(a)));
for (const o of [{}, { symbol: 'x' }, { symbol: 'NASDAQ:A' }, { symbol: 'NASDAQ:A', side: 'buy' }, { symbol: 'NASDAQ:A', side: 'buy', type: 'limit', qty: 0 }, { symbol: 'NASDAQ:A', side: 'buy', type: 'limit', qty: 1 }, { symbol: 'NASDAQ:A', side: 'buy', type: 'stop', qty: 1, price: -1 }, { symbol: 'NASDAQ:A', side: 'buy', type: 'trailing', qty: 1 }, { symbol: 'NASDAQ:A', side: 'buy', type: 'market', qty: 1, stopLoss: -1 }]) add('order', o, told(() => P.validateOrder(o)).refused);

const day = 86400000, t0 = Date.UTC(2026, 8, 1, 14), trades = [];
for (let i = 0; i < 70; i++) trades.push({ id: `t${i}`, symbol: pick(['NASDAQ:AAPL', 'NYSE:KO', 'BINANCE:BTCUSDT']), side: r() < 0.65 ? 'buy' : 'sell', qty: Math.ceil(r() * 20), price: Math.round(r() * 10000) / 100 + 50, time: t0 + Math.floor(r() * 90 * day), ...(r() < 0.3 ? { fee: 1.5 } : {}), ...(r() < 0.4 ? { portfolio: pick(['p1', 'gone']) } : {}) });
const now = t0 + 95 * day;
trades.push({ id: 'today', symbol: 'NASDAQ:AAPL', side: 'buy', qty: 7, price: 104, time: now - day + 3600000 });
const closes = Object.fromEntries(['NASDAQ:AAPL', 'NYSE:KO', 'AMEX:SPY'].map((s) => [s, Array.from({ length: 100 }, (_, i) => [Math.floor(t0 / day) * day + i * day, Math.round(r() * 5000) / 100 + 60]).filter((_, i) => i % 7 < 5)]));
const bars = new Map(Object.entries(closes).map(([s, b]) => [s, b.map(([time, close]) => ({ time, close }))]));
const quote = (s) => (s === 'NYSE:KO' ? undefined : { price: 111, change: 2, time: now - day });
const v = F.valuate(F.holdingsOf(trades), quote, F.lotsOf(trades), now), splits = { 'NASDAQ:AAPL': [{ date: '2026-10-15', ratio: 4 }, { date: '2026-11-20', ratio: 0.5 }] };
add('trades', trades, plain({ holdings: F.holdingsOf(trades).map((h) => [h.symbol, h.qty, h.cost]), sales: [...F.salesOf(trades)].map(([id, s]) => [id, s.qty, s.cost, s.gain, s.fees, s.days, s.buys]).sort(), short: F.ledgerProblems(trades).map((t) => t.id), fees: F.feesOf(trades),
  value: [v.value, v.cost, v.gain, v.gainPct, v.today], rows: v.rows.map((x) => [x.symbol, x.price, x.value, x.gain, x.gainPct, x.today, x.share]), before: [10, 40, 80].map((d) => F.heldBefore(trades, 'NYSE:KO', t0 + d * day, 't3')),
  splits: F.inTodaysShares(trades, new Map(Object.entries(splits))).map((t) => [t.qty, t.price]), known: F.inKnownPortfolios(trades, [{ id: 'p1', name: 'x' }]).map((t) => t.portfolio ?? null) }), { now, t0, closes, splits });
const live = { 'NASDAQ:AAPL': 99, 'AMEX:SPY': 70 };
for (const [step, from, lv, bench] of [[day, null, live, 'AMEX:SPY'], [day, t0 + 30 * day, {}, null], [3600000, now - 9 * day, live, 'AMEX:SPY'], [day, now - 3 * day, live, null]]) {
  const h = F.history(trades, bars, now, step, from ?? -Infinity, new Map(Object.entries(lv)), bench ?? undefined), z = F.rangeResult(h);
  add('history', step, from, lv, bench, [h.length, h.filter((_, i) => i % 10 === 0 || i === h.length - 1).map((p) => [p.t, p.value, p.invested, p.benchmark ?? null, (p.flows ?? []).map((x) => [x.symbol, x.side, x.amount])]), [z.market, z.into, z.out]]);
}
const written = trades.map((t, i) => ({ ...t, ...(i % 4 ? {} : { tags: [['Gap'], ['News', 'Gap'], []][(i / 4) % 3] }), ...(i % 5 ? {} : { note: `n${i}` }) }));
const figures = (g) => ['count', 'net', 'winRate', 'average', 'averageWin', 'averageLoss', 'profitFactor', 'daysWon', 'daysLost'].map((k) => nan(g[k]));
for (const period of [null, '2026', '2026-10', '2025']) {
  const exits = J.exitsOf(written, written, period);
  add('journal', written, period, [exits.map((e) => [e.trade.id, e.net, e.pct, e.tags, e.buys.map((b) => b.id)]), figures(J.resultsOf(exits)), ['symbol', 'tag', 'weekday', 'held'].map((by) => J.groupsOf(exits, by).map((g) => [g.name, figures(g.results)]).sort()), J.lessonOf(exits), J.openBuys(written, written).map((t) => t.id)]);
}
for (const [text, known] of [[' Gap up,  gap  UP , , news', []], ['news,GAP,news ', ['Gap']], ['ş,Ş,' + 'uzun '.repeat(9), []], [Array.from({ length: 14 }, (_, i) => `t${i}`).join(), []], ['', ['a']]]) add('tags', text, known, J.readTags(text, known));
const legLeft = (leg, at) => Math.max(0, (leg.ends - at)), strikesOf = Array.from({ length: 41 }, (_, i) => 60 + i * 2.5);
for (const p of S.PRESETS) for (const [spot, swing] of [[101, 9], [118.3, 0.2], [70, 40]]) {
  const own = S.presetLegs(p.id, strikesOf.map((strike) => ({ strike })), '2026-10-16', spot, swing);
  const legs = own.map((l, i) => ({ ...l, qty: l.qty * (1 + (i % 2)), price: l.kind === 'stock' ? spot : Math.round((1 + r() * 9) * 100) / 100, iv: 0.2 + r() * 0.5, ends: l.kind === 'stock' ? Infinity : now + (30 + (i % 3 === 2 ? 25 : 0)) * day }));
  const s = S.summarize(legs, spot, now, legLeft);
  add('strategy', p.id, spot, swing, legs.map((l) => ({ ...l, ends: l.kind === 'stock' ? null : l.ends })), now, plain([own, [s.cost, s.most, s.least, s.breakevens, s.chance, s.delta, s.gamma, s.theta, s.vega], [0.8, 1, 1.3].map((k) => S.profitAt(legs, spot * k, now + 10 * day, legLeft))]));
}
const aLeg = { kind: 'call', qty: -2, expiry: '2026-01-31', strike: 100, price: null };
add('legs', [aLeg, { ...aLeg, qty: 0 }, { ...aLeg, qty: 1.5 }, { ...aLeg, expiry: 'x' }, { ...aLeg, price: -1 }, { ...aLeg, kind: 'x' }, null, { kind: 'stock', qty: 100, expiry: '', strike: 0, price: 5 }], S.parseLegs([aLeg, { ...aLeg, qty: 0 }, { ...aLeg, qty: 1.5 }, { ...aLeg, expiry: 'x' }, { ...aLeg, price: -1 }, { ...aLeg, kind: 'x' }, null, { kind: 'stock', qty: 100, expiry: '', strike: 0, price: 5 }]));
let copy = { store: 's', version: 3, trades: trades.slice(0, 6), removed: ['x'] };
const start = plain(copy), changes = [];
for (const c of [{ set: [{ ...trades[1], qty: 5 }, { ...trades[8], portfolio: 4 }], remove: ['t2'] }, { set: [trades[2]], remove: [], portfolios: { set: [{ id: 'p1', name: 'Long' }, { id: 'p2', name: 'Short' }], remove: [] } }, { set: [{ ...trades[4], portfolio: undefined }], remove: [], replace: { id: 'r1', trades: [trades[2], { ...trades[4], portfolio: undefined }] } }, { set: [], remove: [], replace: { id: 'r1', trades: [] } }, { set: [trades[0]], remove: ['t4'], replace: { id: 'r2', trades: trades.slice(3, 9), portfolios: [{ id: 'z', name: 'Z' }] }, portfolios: { set: [], remove: ['z'] } }, { set: [], remove: ['t5', 't5', 'nope'] }, { set: [{ ...trades[6], note: 'Gap up', tags: ['Gap', 'News'] }], remove: [] }, { set: [{ ...trades[6], qty: 9 }], remove: [] }, { set: [{ ...trades[6], note: '', tags: [] }, { ...trades[7], note: 5, tags: ['x'.repeat(31)] }], remove: [] }].map(plain)) { copy = applyTradeChange(copy, parseTradeChange(c)); changes.push([c, plain(copy)]); }
add('changes', start, changes);
for (const c of [{}, null, { set: [{}], remove: [] }, { set: [], remove: [3] }, { set: [{ ...trades[0], fee: -1 }], remove: [] }, { set: [{ ...trades[0], qty: 0 }], remove: [] }, { set: [], remove: [], replace: {} }, { set: [], remove: [], portfolios: { set: [{ id: 'a', name: '' }], remove: [] } }, { set: [], remove: [] }]) add('readable', c, !!parseTradeChange(c));
let sc = { version: 1, entries: { 'tickr:a': '1', 'tickr:b': '2' } };
const settled = [];
for (const c of [{ base: 1, set: { 'tickr:c': 'x"y' }, remove: ['tickr:a'] }, { base: 1, set: {}, remove: [] }, { base: 2, set: { 'tickr:b': 'ü' }, remove: ['tickr:none'] }, { base: 3, set: { other: '1' }, remove: [] }, { base: 1.5, set: {}, remove: [] }, { base: 3, set: { 'tickr:': '1' }, remove: [] }, { base: 3, set: { 'tickr:a\n': '1' }, remove: [] }, { base: 3, set: { 'tickr:a': 1 }, remove: [] }, { base: 3, set: [], remove: [] }]) { const p = parseSettingsChange(c), next = p && applySettingsChange(sc, p); if (next) sc = next; settled.push([c, !p ? 'refused' : next ? plain(sc) : 'stale']); }
add('settings', settled);
for (const a of [{ lossOver: 1500, moveOver: 5.5, active: true, created: 1 }, { lossOver: null, moveOver: 3, active: false, created: 1, message: 'm' }, { lossOver: 1e6, moveOver: null, active: false, created: 1, message: '' }, { lossOver: null, moveOver: null, active: true, created: 1 }, { lossOver: -1, moveOver: null, active: true, created: 1 }, { moveOver: 1, active: true, created: 1 }, null]) { const p = parsePortfolioAlert(a); add('portfolio alert', a, p && [plain(p), describePortfolioAlert(p)]); }
for (const x of [0, 999.5, -1234567.4, 1e6, -0.4, -0.5, 12]) add('dollars', x, [dollars(x), signedDollars(x)]);
writeFileSync('shared/tests/shared.json', `[\n${rows.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`);
console.log(rows.length, 'shared answers,', steps.length, 'paper steps');
