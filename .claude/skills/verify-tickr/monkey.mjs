#!/usr/bin/env node
// Uses tickr at random and reports crashes, hangs, nonsense on screen and buttons without a name.
//   SEED=1 STEPS=500 PROFILE=desktop|phone FAULTS=1 node monkey.mjs
// Binance is answered here with made-up bars: a few runs against the real one got this address banned.
import { launch } from './tickr-verify.mjs';

const seed = Number(process.env.SEED || 1);
const steps = Number(process.env.STEPS || 500);
const profile = process.env.PROFILE || 'desktop';
const faults = process.env.FAULTS === '1';
const STEP_LIMIT_MS = 6000;

let state = (seed * 7919) % 2147483647;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const pick = (list) => list[Math.floor(random() * list.length)];
const between = (a, b) => Math.floor(a + random() * (b - a));

const UNIT = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5, M: 2592e6 };
function klines(url) {
  const q = new URL(url).searchParams;
  const interval = q.get('interval') ?? '1h';
  const ms = parseInt(interval, 10) * UNIT[interval.at(-1)];
  const limit = Number(q.get('limit') ?? 500);
  const last = Math.floor(Number(q.get('endTime') ?? Date.now()) / ms) * ms;
  const price = (t) => 45_000 + 4000 * Math.sin(t / 4e8) + 900 * Math.sin(t / 3e7) + 150 * Math.sin(t / 1.1e6);
  return Array.from({ length: limit }, (_, i) => {
    const t = last - (limit - 1 - i) * ms;
    const [open, close] = [price(t), price(t + ms)];
    const row = [open, Math.max(open, close) + 60, Math.min(open, close) - 60, close, 500 + 300 * Math.abs(Math.sin(t))].map((v) => v.toFixed(2));
    return [t, ...row, t + ms - 1, '1', 100, (row[4] / 2).toFixed(2), '1', '0'];
  });
}

const PAIRS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'ETHBTC'];
function binance(route) {
  const url = route.request().url();
  const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  const row = (symbol) => ({ symbol, price: '45000', lastPrice: '45000', openPrice: '44000', highPrice: '46000', lowPrice: '43000', volume: '1000', quoteVolume: '9000000' });
  if (url.includes('/klines')) {
    return json(klines(url));
  }
  if (url.includes('/ticker/')) {
    const one = new URL(url).searchParams.get('symbol');
    return json(one ? row(one) : PAIRS.map(row));
  }
  if (url.includes('/exchangeInfo')) {
    return json({ symbols: PAIRS.map((symbol) => ({ symbol, status: 'TRADING', contractType: 'PERPETUAL' })) });
  }
  return url.includes('/ping') ? json({}) : route.fulfill({ status: 503, body: '' });
}

const driver = await launch({ profile, gpu: profile === 'desktop' });
const page = await driver.newPage();
await page.context().route(/binance\.(com|vision)/, binance);
await page.routeWebSocket(/binance\.com/, () => {});

const found = [];
const log = [];
const note = (what) => found.push([what, log.slice(-8).join(' > ')]);
page.on('pageerror', (e) => {
  // WebKit raises one of these for each request a reload cuts off.
  if (!/access control checks/.test(String(e))) {
    note(e.stack?.split('\n').slice(0, 5).join(' | ') || String(e));
  }
});
page.on('console', (m) => {
  if (m.type() === 'error' && !/net::|Failed to load resource|access control checks/.test(m.text())) {
    note(`console: ${m.text().slice(0, 300)}`);
  }
});
page.on('dialog', (d) => d.dismiss());
page.on('filechooser', () => {});
page.on('download', (d) => d.cancel().catch(() => {}));

await page.addInitScript(() => {
  window.nonsense = new Set();
  const draw = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...at) {
    const stack = /NaN|undefined|Infinity|\[object/.test(String(text)) ? (new Error().stack ?? '') : '';
    // A Pine script writes NaN itself for a missing value.
    if (stack && !stack.includes('scriptRender')) {
      window.nonsense.add(`on the chart: ${text} | ${stack.split('\n').slice(2, 6).map((l) => l.trim().replace(/http\S*assets\//, '')).join(' < ')}`);
    }
    return draw.call(this, text, ...at);
  };
});

const scan = () =>
  page
    .evaluate(() => {
      if (!document.querySelector('#panes canvas')) {
        return [];
      }
      const out = [...window.nonsense];
      window.nonsense.clear();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.offsetParent && !n.parentElement.closest('script, style, textarea') && /\bNaN\b|\bundefined\b|\bInfinity\b|\[object/.test(n.data)) {
          out.push(`on the page: ${n.data.trim().slice(0, 80)}`);
        }
      }
      for (const b of document.querySelectorAll('button')) {
        if (b.offsetParent && !b.innerText.trim() && !b.title && !b.dataset.tip && !b.getAttribute('aria-label')) {
          out.push(`button without a name: ${b.outerHTML.slice(0, 90)}`);
        }
      }
      return out;
    })
    .then((list) => list.forEach(note), () => {});

const chart = async () => {
  const boxes = await page.evaluate(() => [...document.querySelectorAll('#panes canvas.chart-canvas')].map((c) => c.getBoundingClientRect().toJSON()));
  return pick(boxes) ?? { x: 0, y: 0, width: 100, height: 100 };
};
const spot = (b) => [b.x + random() * b.width, b.y + random() * b.height];
const API = /\/api\/(?!stream)/;
const KEYS = 'Alt+t Alt+w Alt+b Alt+h Alt+v Alt+f Alt+l Alt+k Alt+r Delete Control+z Control+y Escape Escape Control+c Control+v ArrowLeft ArrowRight ArrowUp ArrowDown Home End / ? Control+k Enter Tab 5'.split(' ');

const act = {
  key: async () => {
    const key = pick(KEYS);
    await page.keyboard.press(key);
    return key;
  },
  type: async () => {
    const text = pick(['rsi', 'btc', 'fib', '0', '-5', '1e9', 'kagi', 'renko', 'heat', 'eth/btc', '<b>']);
    await page.keyboard.type(text);
    return `type ${text}`;
  },
  click: async () => {
    const [x, y] = spot(await chart());
    await page.mouse.click(x, y, { button: random() < 0.2 ? 'right' : 'left', clickCount: random() < 0.15 ? 2 : 1 });
    return `click ${x | 0},${y | 0}`;
  },
  drag: async () => {
    const box = await chart();
    await page.mouse.move(...spot(box));
    await page.mouse.down();
    await page.mouse.move(...spot(box), { steps: 4 });
    await page.mouse.up();
    return 'drag';
  },
  wheel: async () => {
    if (profile === 'phone') {
      return '-';
    }
    await page.mouse.move(...spot(await chart()));
    await page.mouse.wheel(between(-300, 300), between(-600, 600));
    return 'wheel';
  },
  control: () =>
    page.evaluate(([at, option]) => {
      const top = document.querySelector('.ctx-menu') || [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
      const label = (e) => (e.innerText || e.title || e.dataset.tip || e.getAttribute('aria-label') || e.name || e.tagName).replace(/\s+/g, ' ').slice(0, 40);
      const all = [...top.querySelectorAll('button, select, input[type=checkbox], [role=tab], li')].filter(
        (e) => e.offsetParent && !e.disabled && !/back up|restore|install|import|image|csv|download|copy|connect us|reload/i.test(label(e)),
      );
      const e = all[Math.floor(at * all.length)];
      if (!e) {
        return '-';
      }
      if (e.tagName === 'SELECT') {
        e.selectedIndex = Math.floor(option * e.options.length);
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
        return `select ${e.value}`;
      }
      const name = label(e);
      e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      e.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      e.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      e.click();
      return `press ${name}`;
    }, [random(), random()]),
  field: () =>
    page.evaluate(([at, value]) => {
      const all = [...document.querySelectorAll('dialog[open] input:not([type=checkbox], [type=file])')].filter((e) => e.offsetParent);
      const e = all[Math.floor(at * all.length)];
      if (!e) {
        return '-';
      }
      e.value = e.type === 'color' ? '#ff8800' : value;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      return `field ${value}`;
    }, [random(), pick(['0', '-1', '', '99999', '0.5', 'abc', '14'])]),
  reload: async () => {
    if (random() > 0.1) {
      return '-';
    }
    await page.context().setOffline(false);
    await page.reload();
    await page.waitForTimeout(800);
    return 'RELOAD';
  },
  resize: async () => {
    if (profile === 'phone' || random() < 0.6) {
      return '-';
    }
    const size = { width: between(700, 1700), height: between(450, 1000) };
    await page.setViewportSize(size);
    return `size ${size.width}x${size.height}`;
  },
  fault: async () => {
    const kind = faults ? pick(['offline', 'online', 'online', 'errors', 'answers']) : '';
    if (kind === 'offline' || kind === 'online') {
      await page.context().setOffline(kind === 'offline');
    } else if (kind === 'errors') {
      await page.route(API, (r) => (random() < 0.5 ? r.fulfill({ status: pick([500, 502, 503, 404]), body: pick(['', '<html>', '{"error":"no"}']) }) : r.continue()));
    } else if (kind === 'answers') {
      await page.unroute(API).catch(() => {});
    }
    return kind || '-';
  },
};
const MIX = ['key', 'key', 'type', 'click', 'click', 'drag', 'drag', 'wheel', 'control', 'control', 'control', 'control', 'control', 'field', 'field', 'reload', 'resize', 'fault'];

await page.goto('/?symbol=BINANCE:BTCUSDT');
await page.waitForFunction(() => /O\s*[\d,.]+|%/.test(document.querySelector('#panes .legend')?.innerText ?? ''), null, { timeout: 10_000 });
let hangs = 0;
for (let i = 0; i < steps && hangs < 3; i++) {
  const kind = pick(MIX);
  const limit = new Promise((_, reject) => setTimeout(() => reject(new Error('hang')), STEP_LIMIT_MS));
  const done = await Promise.race([act[kind](), limit]).catch((e) => {
    if (e.message === 'hang') {
      hangs++;
      note(`HANG in ${kind}`);
    }
    return `! ${e.message.split('\n')[0].slice(0, 60)}`;
  });
  if (done !== '-') {
    log.push(done);
  }
  if (i % 6 === 0) {
    await scan();
  }
  if (random() < 0.5) {
    await page.waitForTimeout(between(5, 150));
  }
}

const kinds = new Map();
for (const [what, after] of found) {
  const key = what.replace(/\d+/g, '#');
  kinds.set(key, { what, after, times: (kinds.get(key)?.times ?? 0) + 1 });
}
console.log(`seed ${seed} ${profile}${faults ? ' with faults' : ''}: ${log.length} actions, ${found.length} problems`);
for (const { what, after, times } of kinds.values()) {
  console.log(`  x${times} ${what}\n     after ${after}`);
}
await driver.close();
process.exit(found.length ? 1 : 0);
