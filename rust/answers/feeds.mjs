// Writes feed/tests/feeds.json: what today's feeds make of one made-up source, as history and live.
import { writeFileSync } from 'node:fs';
import { ResamplingFeed } from '../../src/data/resample.ts';
import { SpreadFeed } from '../../src/data/spread.ts';
import { IndexFeed } from '../../src/data/indexFeed.ts';
import { PERP_PROFILE } from '../../src/data/perpProfile.ts';
import { NEW_YORK_CALENDAR, UTC_CALENDAR, intervalMs, periodStart } from '../../src/data/intervals.ts';
import { stockSession } from '../../src/data/sessions.ts';

const DAY = 86_400_000;
const END = Date.UTC(2026, 5, 10, 14, 37);
const BEGIN = Date.UTC(2025, 9, 1);

// A price that depends on the moment only, so that both sides make the same bars.
const wave = (t, k) => 100 + ((Math.floor(t / 60_000) * 7919 + k * 31) % 997) / 8;
const isGap = (t, gaps) => gaps && Math.floor(t / 1.7e7) % 5 === 0;

function made(symbol, interval, begin, gaps, calendar) {
  const k = symbol.length;
  const ms = intervalMs(interval);
  return (time) => {
    const at = wave(time, k);
    const to = wave(time + ms, k);
    return time < begin || isGap(time, gaps) || periodStart(time, interval, calendar) !== time
      ? null
      : { time, open: at, high: Math.max(at, to) + 1, low: Math.min(at, to) - 1, close: to, volume: 1 + (Math.floor(time / 60_000) % 97), buyVolume: Math.floor(time / 60_000) % 7 };
  };
}

// `span` pages by a stretch of time, as Alpaca does. Otherwise pages are filled.
class Source {
  constructor({ gaps = false, span = null, begin = BEGIN, calendar = UTC_CALENDAR, sessions = false } = {}) {
    Object.assign(this, { gaps, span, begin, calendar });
    this.followers = [];
    if (sessions) {
      this.sessions = async (_s, from, to) => {
        const out = [];
        for (let d = Math.floor(from / DAY); d <= Math.floor(to / DAY); d++) {
          if ((d + 4) % 7 % 6 !== 0) {
            const date = new Date(d * DAY).toISOString().slice(0, 10);
            out.push(stockSession({ d: date, pre: '04:00', o: '09:30', c: d % 50 === 0 ? '13:00' : '16:00', post: '20:00' }));
          }
        }
        return out;
      };
    }
  }
  async fetchCandles(symbol, interval, { endTime = END, limit = 1000 } = {}) {
    const ms = intervalMs(interval);
    const bar = made(symbol, interval, this.begin, this.gaps, this.calendar);
    const out = [];
    let t = periodStart(Math.min(endTime, END), interval, this.calendar);
    const stop = this.span ? t - this.span : -Infinity;
    while (out.length < limit && t >= this.begin && t > stop) {
      const b = bar(t);
      if (b) {
        out.push(b);
      }
      t = periodStart(t - 1, interval, this.calendar);
    }
    return out.reverse();
  }
  subscribeCandles(symbol, interval, onCandle, onState) {
    onState?.('open');
    const bar = made(symbol, interval, this.begin, false, this.calendar);
    this.followers.push((t) => {
      const b = bar(periodStart(t, interval, this.calendar));
      if (b) {
        onCandle(b);
      }
    });
    return () => {};
  }
  subscribeTickers() {
    return () => {};
  }
  async searchSymbols() {
    return [];
  }
}

const row = (c) => [c.time, c.open, c.high, c.low, c.close, c.volume, c.buyVolume ?? null];
const summed = (bars) => {
  const pick = bars.length > 6 ? [...bars.slice(0, 3), bars[bars.length >> 1], ...bars.slice(-2)] : bars;
  const sum = (f) => bars.reduce((s, c) => s + f(c), 0);
  return { count: bars.length, rows: pick.map(row), sums: [sum((c) => c.open), sum((c) => c.high), sum((c) => c.low), sum((c) => c.close), sum((c) => c.volume)] };
};
const settled = () => new Promise((r) => setTimeout(r, 5));

const NATIVES = ['1m', '5m', '15m', '1h', '1d'];
const SOURCES = {
  whole: () => new ResamplingFeed(new Source(), { natives: NATIVES, calendar: UTC_CALENDAR, zone: 'utc' }),
  gaps: () => new ResamplingFeed(new Source({ gaps: true }), { natives: NATIVES, calendar: UTC_CALENDAR, zone: 'utc' }),
  young: () => new ResamplingFeed(new Source({ begin: END - 40 * DAY - 12_345 }), { natives: NATIVES, calendar: UTC_CALENDAR, zone: 'utc' }),
  stocks: () => new ResamplingFeed(new Source({ calendar: NEW_YORK_CALENDAR, sessions: true, span: 5 * DAY }), { natives: NATIVES, calendar: NEW_YORK_CALENDAR, zone: 'new-york' }),
  perps: () => new ResamplingFeed(new Source({ begin: END - 100 * DAY }), { ...PERP_PROFILE, page: 1500 }),
};
SOURCES.index = () => new IndexFeed(SOURCES.perps(), SOURCES.stocks(), new Source({ begin: BEGIN - 300 * DAY }));
SOURCES.spread = () => new SpreadFeed(() => ({
  fetchCandles: (s, i, o) => (s.startsWith('NASDAQ') ? stocks : crypto).fetchCandles(s, i, o),
  subscribeCandles: (s, i, ...rest) => (s.startsWith('NASDAQ') ? stocks : crypto).subscribeCandles(s, i, ...rest),
}));
const stocks = SOURCES.stocks();
const crypto = SOURCES.gaps();

const ALL = ['1m', '2m', '5m', '10m', '45m', '1h', '90m', '3h', '4h', '7h', '1d', '2d', '3d', '1w', '2w', '1M', '3M'];
const SYMBOLS = {
  whole: ['BINANCE:BTCUSDT'],
  gaps: ['BINANCE:ETHUSDT'],
  young: ['BINANCE:NEWUSDT'],
  stocks: ['NASDAQ:AAPL'],
  perps: ['INDEX:SPX', 'INDEX:GOLD', 'INDEX:BRENT', 'INDEX:EURUSD'],
  index: ['INDEX:SPX', 'INDEX:GOLD', 'INDEX:VIX', 'INDEX:DJI', 'INDEX:RUT', 'INDEX:US10Y', 'INDEX:EURUSD'],
  spread: ['SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT', 'SPREAD:NASDAQ:AAPL-2*BINANCE:BTCUSDT', 'SPREAD:1/(BINANCE:BTCUSDT-100)'],
};

const history = [];
for (const [source, symbols] of Object.entries(SYMBOLS)) {
  const feed = SOURCES[source]();
  for (const symbol of symbols) {
    for (const interval of ALL) {
      for (const [end, limit, regularHours] of [[END, 300, false], [END - 9 * DAY - 777, 40, true], [END, 1, true], [END - 20 * DAY, 2500, false]]) {
        const answer = await feed.fetchCandles(symbol, interval, { endTime: end, limit, regularHours }).then(summed, (e) => ({ error: e.message, kind: e.kind ?? null }));
        history.push({ source, symbol, interval, end, limit, regularHours, supports: feed.supportsInterval(symbol, interval), ...answer });
      }
    }
  }
}

const live = [];
for (const [source, symbol, intervals] of [
  ['whole', 'BINANCE:BTCUSDT', ['5m', '10m', '45m', '4h', '2d', '1w', '3M']],
  ['gaps', 'BINANCE:ETHUSDT', ['10m', '3h', '1w']],
  ['young', 'BINANCE:NEWUSDT', ['2w', '3M']],
  ['spread', 'SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT', ['5m', '1h']],
]) {
  for (const interval of intervals) {
    for (const warm of [false, true]) {
      const inner = new Source({ gaps: source === 'gaps', begin: source === 'young' ? END - 40 * DAY - 12_345 : BEGIN });
      const made = new ResamplingFeed(inner, { natives: NATIVES, calendar: UTC_CALENDAR, zone: 'utc' });
      const feed = source === 'spread' ? new SpreadFeed(() => made) : made;
      const seed = (await feed.fetchCandles(symbol, interval, { limit: 3 })).at(-1);
      const fresh = warm ? feed : source === 'spread' ? feed : new ResamplingFeed(inner, { natives: NATIVES, calendar: UTC_CALENDAR, zone: 'utc' });
      const told = [];
      fresh.subscribeCandles(symbol, interval, (c) => told.push(row(c)), undefined, seed);
      await settled();
      const steps = [];
      for (let k = 0; k < 30; k++) {
        told.length = 0;
        inner.followers.forEach((f) => f(END + k * intervalMs(interval) * 0.21));
        steps.push(told.at(-1) ?? null);
      }
      live.push({ source, symbol, interval, warm, steps });
    }
  }
}
writeFileSync('rust/feed/tests/feeds.json', JSON.stringify({ history, live }));
console.log(`feeds: ${history.length} loads, ${live.length} bars followed`);
