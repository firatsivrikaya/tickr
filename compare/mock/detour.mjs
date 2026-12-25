// Loaded into today's server before it starts: every address outside this machine leads to the made-up one, and the clock
// runs ahead by TICKR_AHEAD milliseconds.
const base = process.env.TICKR_UPSTREAM, ahead = Number(process.env.TICKR_AHEAD ?? 0);
const to = (url) => { const u = new URL(String(url)); return u.hostname === '127.0.0.1' ? String(url) : `${base}/${u.host}${u.pathname}${u.search}`; };
const { fetch: real, WebSocket: Socket, Date: Clock } = globalThis;
globalThis.fetch = (url, init) => real(to(url.url ?? url), { ...init, headers: { ...init?.headers, 'x-from': 'today' } });
globalThis.WebSocket = class extends Socket { constructor(url, protocols) { super(to(url).replace(/^http/, 'ws'), protocols); } };
if (ahead) globalThis.Date = class extends Clock { constructor(...a) { if (a.length) super(...a); else super(Clock.now() + ahead); } static now() { return Clock.now() + ahead; } };
