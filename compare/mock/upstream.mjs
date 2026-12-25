// Made-up outside sources, the same for both servers. Everything is worked out from its name and time, so the same
// question always has the same answer.
import { createHash } from 'node:crypto';
import http from 'node:http';
import { rates } from './rates.mjs';
import { sec } from './sec.mjs';
import { usStocksTrade } from '../../ts/src/data/marketSessions.ts';
import { newYorkOffset, newYorkTime } from '../../ts/src/data/sessions.ts';

const DAY = 86400000, MIN = 60000;
const roll = (...parts) => createHash('md5').update(parts.join('|')).digest().readUInt32LE(0) / 2 ** 32;
const round = (v) => Math.round(v * 100) / 100, iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z');
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
export const price = (s, t) => round((30 + 200 * roll(s)) * (1 + 0.2 * Math.sin(t / (40 * DAY) + 9 * roll(s)) + 0.01 * Math.sin(t / 5e6)));
export const names = ['AAPL', 'MSFT', 'SPY', 'QQQ', 'NVDA', 'KO', 'BRK.B', 'F', 'AA', 'AAL', 'NEWCO', 'GLD', 'TSLA', 'AMZN', 'OTCX'];
const listedAt = (s) => (s === 'NEWCO' ? Date.UTC(2026, 5, 2, 4) : 0);
const steps = { '1Min': MIN, '5Min': 5 * MIN, '15Min': 15 * MIN, '30Min': 30 * MIN, '1Hour': 60 * MIN };
const nyMidnight = (day) => { const l = day * DAY; return l - newYorkOffset(l + 4 * 3600000); };
function bar(s, t, step, feed) {
  const r = (k) => roll(s, t, feed === 'iex' ? 'iex' : 'x', k), o = price(s, t), c = price(s, t + step);
  return { t: iso(t), o, h: round(Math.max(o, c) + r(1)), l: round(Math.min(o, c) - r(2)), c, v: Math.floor(r(3) * 1e5) + 1, n: 5, vw: round((o + c) / 2) };
}
function* times(tf, from, to) {
  if (steps[tf]) { const st = steps[tf]; for (let t = Math.ceil(from / st) * st; t <= to; t += st) yield t; return; }
  for (let d = Math.floor(from / DAY) - 1; d <= to / DAY + 1; d++) {
    const t = nyMidnight(d); if (t < from || t > to) continue; const date = new Date(d * DAY);
    if (tf === '1Day' ? usStocksTrade(d * DAY) : tf === '1Week' ? date.getUTCDay() === 1 : date.getUTCDate() === 1) yield t;
  }
}
function barsOf(s, tf, from, to, feed, newest, enough) {
  if (newest && steps[tf]) for (let span = 1500 * steps[tf]; to - span > from; span *= 3) { const near = barsOf(s, tf, to - span, to, feed, false, 0); if (near.length > enough) return near.reverse(); }
  const out = []; if (s === 'OTCX') return out;
  for (const t of times(tf, Math.max(from, listedAt(s) && !steps[tf] ? listedAt(s) : 0), to)) {
    if (steps[tf]) { const local = t + newYorkOffset(t), h = (local % DAY) / 3600000, wd = new Date(local).getUTCDay(); if (feed === 'boats') { if (h >= 4 && h < 20 && roll(s, t, 'odd') > 0.02) continue; if (roll(s, t, 'gap') < 0.6) continue; } else { if ((h < 4 || h >= 20 || wd === 0 || wd === 6) && roll(s, t, 'late') > 0.01) continue; if (feed === 'iex' && roll(s, t, 'iex') < 0.3) continue; } }
    out.push(bar(s, t, steps[tf] ?? DAY, feed));
  }
  return newest ? out.reverse() : out;
}
const cache = new Map();
function snapshot(s, feed, now) {
  const live = feed === 'iex' || feed === 'sip' ? now : now - 15 * MIN, day = Math.floor((live + newYorkOffset(live)) / DAY);
  let d = day; if (!usStocksTrade(d * DAY) || live < nyMidnight(d) + 4 * 3600000 || roll(s, 'stale', feed) < 0.15) do d--; while (!usStocksTrade(d * DAY));
  let p = d - 1; while (!usStocksTrade(p * DAY)) p--;
  let at = Math.min(live, newYorkTime(ymd(d * DAY), feed === 'iex' ? '16:00' : '20:00')) - Math.floor(roll(s, feed) * 5 * MIN);
  if (feed === 'overnight') at = live - Math.floor(roll(s, 'n') * 3e6);
  if (roll(s, feed, 'late') < 0.2) at += 3 * 3600000 <= now - at ? 2.5 * 3600000 : 0;
  at = Math.floor(at / 1000 / 30) * 30000;
  if (printed[s]) return { latestTrade: { p: printed[s].p, t: printed[s].t, s: 5 }, dailyBar: bar(s, nyMidnight(d), DAY, feed), prevDailyBar: bar(s, nyMidnight(p), DAY, feed) };
  if (roll(s, feed, 'none') < 0.08) return { latestTrade: null, dailyBar: bar(s, nyMidnight(d), DAY, feed), prevDailyBar: null };
  return { latestTrade: { p: price(s, at), t: iso(at).replace('Z', '.123456789Z'), s: 100 }, dailyBar: bar(s, nyMidnight(d), DAY, feed), prevDailyBar: bar(s, nyMidnight(p), DAY, feed) };
}
export const calls = [];
// Prices sent on the stream, which quotes then agree with.
export const printed = {};
export const mail = [];
const answers = { 'discord.com': [204, ''], 'api.telegram.org': [200, { ok: true }], 'hook.test': [400, 'bad hook'], 'push.test': [201, ''], 'gone.test': [410, ''] };
const actions = (s) => { const list = []; for (let y = 2015; y <= 2027; y++) for (const m of [2, 5, 8, 11]) list.push({ symbol: s, ex_date: `${y}-0${m}-09`.replace(/-0(\d\d)/, '-$1'), rate: round(roll(s, y, m)), ...(roll(s, y, m, 'p') > 0.2 && { payable_date: `${y}-12-30` }), ...(roll(s, y, m, 's') > 0.9 && { special: true }) }); return list; };
export function alpaca(path, q, now, headers) {
  if (headers['apca-api-key-id'] !== 'KEYKEYKEY') return [401, { message: 'forbidden.' }];
  const list = (q.get('symbols') ?? '').split(','), skip = Number(q.get('page_token') ?? 0), from = q.get('start') ? Date.parse(q.get('start')) : 0, to = q.get('end') ? Date.parse(q.get('end')) : now;
  if (path === '/v2/stocks/bars') {
    const tf = q.get('timeframe'), feed = q.get('feed'), size = Math.min(Number(q.get('limit')), 4000), newest = q.get('sort') === 'desc', key = [list, tf, feed, newest, newest && skip + size, Math.floor(from / MIN), Math.floor(to / MIN)].join('|');
    let all = cache.get(key); if (!all) { all = list.sort().flatMap((s) => barsOf(s, tf, Math.floor(from / MIN) * MIN, Math.floor(to / MIN) * MIN, feed, newest, skip + size).map((b) => [s, b])); if (cache.size > 200) cache.clear(); cache.set(key, all); }
    const bars = {}; for (const [s, b] of all.slice(skip, skip + size)) (bars[s] ??= []).push(b);
    return [200, { bars: Object.keys(bars).length || roll(key) > 0.5 ? bars : null, next_page_token: skip + size < all.length ? String(skip + size) : null }];
  }
  if (path === '/v2/stocks/snapshots') return [200, Object.fromEntries(list.filter((s) => names.includes(s)).map((s) => [s, snapshot(s, q.get('feed'), Math.floor(now / 6e5) * 6e5)]))];
  if (path === '/v1beta1/news') return [200, { news: [{ id: 7, created_at: '2026-12-23T14:30:00Z', headline: 'A &amp; B <b>rise</b> &#8212; again&nbsp;&nbsp;now', summary: ' <p>One\n two</p> &unknown; &#x41; &', source: 'benzinga', url: 'https://x.test/a', symbols: [q.get('symbols'), 'SPY'] }, { id: 8, created_at: 'x', headline: 'No link', url: 'javascript:1' }, { id: 9, created_at: '2026-12-22T14:30:00.5Z', headline: 'ü 5 < 6 > 4', url: 'http://x.test/b' }] }];
  if (path === '/v1/corporate-actions') {
    const start = q.get('start'), end = q.get('end') ?? '2026-12-31', types = q.get('types'), within = (x) => x.ex_date >= start && x.ex_date <= end, all = list.flatMap(actions).filter(within), size = 25;
    const splits = types.includes('split') && !skip ? list.map((s) => ({ symbol: s, ex_date: '2024-06-10', old_rate: 1, new_rate: 2 + Math.floor(roll(s) * 5) })) : undefined;
    return [200, { corporate_actions: { cash_dividends: all.slice(skip, skip + size), ...(splits && { forward_splits: splits, reverse_splits: [{ symbol: list[0], ex_date: '2020-01-02', old_rate: 10, new_rate: 1 }] }) }, next_page_token: skip + size < all.length ? String(skip + size) : null }];
  }
  if (path === '/v1beta1/screener/stocks/most-actives') return [200, { most_actives: (q.get('by') === 'volume' ? ['SPY', 'NVDA', 'ZZZ', 'F'] : ['NVDA', 'AAPL', 'OTCX']).map((symbol) => ({ symbol })) }];
  if (path === '/v1beta1/screener/stocks/movers') return [200, { gainers: [{ symbol: 'F' }, { symbol: 'AA' }], losers: [{ symbol: 'KO' }, { symbol: 'NVDA' }] }];
  if (path === '/v2/calendar') { const out = []; for (let t = Date.parse(q.get('start')); t <= Date.parse(q.get('end')); t += DAY) if (usStocksTrade(t)) out.push({ date: ymd(t), open: '09:30', close: /-(12-24|11-27)$/.test(ymd(t)) ? '13:00' : '16:00', session_open: '0400', session_close: /-(12-24|11-27)$/.test(ymd(t)) ? '1700' : '2000' }); return [200, out]; }
  if (path === '/v2/assets') return [200, names.map((symbol, i) => ({ symbol, name: ['Apple Inc.', 'Microsoft', 'SPDR S&P 500', 'Invesco QQQ', 'NVIDIA Aa', 'Coca-Cola', 'Berkshire B', 'Ford Motor', 'Alcoa', 'American Airlines', 'New Company', 'Gold Shares', 'Tesla', 'Amazon aapl', 'Over Counter'][i], exchange: symbol === 'OTCX' ? 'OTC' : i % 2 ? 'NASDAQ' : 'NYSE', status: 'active', tradable: symbol !== 'TSLA' }))];
  if (path === '/v2/options/contracts') {
    const s = q.get('underlying_symbols'), day = Date.parse(q.get('expiration_date_gte')), root = s.replace(/[^A-Z]/g, ''), all = []; if (s === 'OTCX') return [200, { option_contracts: [] }];
    for (const d of [0, 1, 3, 9, 30, 62, 200, 400]) for (let i = 0; i < 60; i++) for (const type of ['put', 'call']) { const strike = Math.round(price(s, now) * 0.7) + i * 1.5, expiration_date = ymd(day + d * DAY); all.push({ expiration_date, root_symbol: roll(s, d, i, 'r') < 0.03 ? `${root}1` : root, type, strike_price: String(strike), open_interest: roll(s, d, i, type) < 0.1 ? null : String(Math.floor(roll(s, d, i, type) * 9000)), open_interest_date: roll(d, i) < 0.1 ? null : ymd(day - (1 + (i % 3)) * DAY) }); }
    return [200, { option_contracts: all.slice(skip, skip + 333), next_page_token: skip + 333 < all.length ? String(skip + 333) : null }];
  }
  if (path.startsWith('/v1beta1/options/snapshots/')) {
    const s = decodeURIComponent(path.split('/').at(-1)), root = s.replace(/[^A-Z]/g, ''), one = q.get('expiration_date'), lo = one ?? q.get('expiration_date_gte'), hi = one ?? q.get('expiration_date_lte'), [a, b] = [Number(q.get('strike_price_gte') ?? 0), Number(q.get('strike_price_lte') ?? 1e9)], out = [], today = ymd(now + newYorkOffset(now)), spot = price(s, Math.floor(now / 6e5) * 6e5);
    for (const d of [0, 1, 3, 9, 30, 62, 200, 400]) { const day = ymd(Date.parse(today) + d * DAY); if (day < lo || day > hi) continue; for (let i = 0; i < 60; i++) for (const c of ['P', 'C']) { const strike = Math.round(price(s, now) * 0.7) + i * 1.5; if (strike < a || strike > b || roll(s, d, i, c, 'q') < 0.05) continue; const inside = Math.max(0, c === 'C' ? spot - strike : strike - spot), mid = inside + 0.4 + 3 * roll(s, d, i) * (1 + d / 50), r = roll(s, d, i, c);
      out.push([`${r > 0.98 ? `${root}1` : root}${day.slice(2).replaceAll('-', '')}${c}${String(Math.round(strike * 1000)).padStart(8, '0')}`, { ...(r > 0.1 && { dailyBar: { t: iso(nyMidnight(Date.parse(today) / DAY - (r > 0.9 ? 1 : 0))), v: Math.floor(r * 500) } }), ...(r > 0.05 && { latestQuote: { bp: r > 0.95 ? 0 : round(mid - 0.05), ap: round(mid + 0.05) } }), ...(r > 0.2 && { latestTrade: { p: round(mid), t: '2026-12-21T18:00:00.5Z' } }), ...(d > 0 && r > 0.1 && { impliedVolatility: 0.2 + r / 3, greeks: { delta: r, gamma: 0.01, theta: -0.05, vega: 0.2 } }) }]); } }
    return [200, { snapshots: Object.fromEntries(out.slice(skip, skip + 100)), next_page_token: skip + 100 < out.length ? String(skip + 100) : null }];
  }
  if (path === '/v2/account') return [200, { id: 'a' }];
  return [404, { message: 'not found' }];
}
// The least of a web socket server: whole text frames, both ways.
export const tape = { said: [], sockets: new Set(), greet: null };
function frame(text) { const b = Buffer.from(text), n = b.length; const h = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255])]); return Buffer.concat([h, b]); }
function upgrade(req, socket) {
  const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
  const s = { path: req.url, trades: new Set(), send: (v) => socket.write(frame(JSON.stringify(v))), end: () => socket.destroy() }; tape.sockets.add(s);
  let held = Buffer.alloc(0);
  socket.on('error', () => {}); socket.on('close', () => tape.sockets.delete(s));
  socket.on('data', (d) => {
    held = Buffer.concat([held, d]);
    while (held.length >= 6) {
      const op = held[0] & 15; let n = held[1] & 127, at = 2; if (n === 126) { n = held.readUInt16BE(2); at = 4; } if (held.length < at + 4 + n) return;
      const mask = held.subarray(at, at + 4), body = Buffer.from(held.subarray(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i % 4]); held = held.subarray(at + 4 + n);
      if (op === 8) { socket.end(Buffer.from([0x88, 0])); return; } if (op !== 1) continue;
      const m = JSON.parse(body.toString()); s.name ??= m.key; if (m.method === 'ping') s.send({ channel: 'pong' }); tape.said.push([s, m]); tape.greet?.(s, m);
    }
  });
  if (req.url.includes('alpaca')) s.send([{ T: 'success', msg: 'connected' }]);
}
export function open(port, ahead) {
  let refuse = 0;
  const server = http.createServer(async (req, res) => {
    let sent = ''; for await (const c of req) sent += c;
    const u = new URL(req.url, 'http://x'), [, host, ...rest] = u.pathname.split('/'), path = `/${rest.join('/')}`, now = Date.now() + ahead;
    calls.push({ host, path, query: host.includes('hyperliquid') ? JSON.parse(sent).req : Object.fromEntries(u.searchParams), at: now, who: req.headers['x-from'] ?? 'rust', agent: host.endsWith('sec.gov') ? req.headers['user-agent'] : undefined });
    if (host === 'control') { refuse = Number(u.searchParams.get('refuse')); return res.end('ok'); }
    let out;
    if (host in answers || host === 'ntfy.sh') { const from = req.headers['x-from'] ?? 'rust', first = !mail.some((m) => m.from === from && m.host === host && m.sent === sent); mail.push({ from, host, path, sent, auth: req.headers.authorization, ttl: req.headers.ttl, urgency: req.headers.urgency, at: now }); const a = host === 'ntfy.sh' ? (first && !sent.includes('tickr test') ? [500, 'later'] : [200, {}]) : answers[host]; res.writeHead(a[0]); return res.end(typeof a[1] === 'string' ? a[1] : JSON.stringify(a[1])); }
    if (refuse > 0) { refuse--; res.setHeader('retry-after', '1'); out = [429, { message: 'too many requests.' }]; } else out = host.endsWith('alpaca.markets') ? alpaca(path, u.searchParams, now, req.headers) : host.endsWith('sec.gov') ? sec(host, path, u.searchParams) : (rates(host, path, u.searchParams, now, sent) ?? [404, {}]);
    setTimeout(() => { res.writeHead(out[0], { 'content-type': 'application/json' }); res.end(typeof out[1] === 'string' || Buffer.isBuffer(out[1]) ? out[1] : JSON.stringify(out[1])); }, 5 + 10 * Math.random());
  });
  server.on('upgrade', upgrade);
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}
export { print } from './rates.mjs';
