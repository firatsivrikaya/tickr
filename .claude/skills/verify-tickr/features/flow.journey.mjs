#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { launch } from '../tickr-verify.mjs';

const { values } = parseArgs({ options: { id: { type: 'string' }, profile: { type: 'string', default: 'desktop' } } });
const { profile, id } = values;
const phone = profile === 'phone';
const driver = await launch({ id, profile, gpu: !phone });
const page = await driver.newPage();
const out = { profile };
const fail = [];
const check = (name, ok, detail = '') => {
  out[name] = ok ? 'ok' : `FAIL ${detail}`;
  if (!ok) {
    fail.push(name);
  }
};

await page.addInitScript(() => {
  const stats = { n: 0, total: 0, max: 0, over1: 0 };
  window.__flow = stats;
  window.__subs = [];
  const raf = window.requestAnimationFrame.bind(window);
  const isFlow = new WeakMap();
  window.requestAnimationFrame = (cb) => {
    let flow = isFlow.get(cb);
    if (flow === undefined) {
      flow = cb.toString().includes('fl-last');
      isFlow.set(cb, flow);
    }
    if (!flow) {
      return raf(cb);
    }
    return raf((t) => {
      const a = performance.now();
      cb(t);
      const d = performance.now() - a;
      stats.n++;
      stats.total += d;
      stats.max = Math.max(stats.max, d);
      if (d > 1) {
        stats.over1++;
      }
    });
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (text) {
    try {
      const m = JSON.parse(text);
      if (m.method === 'SUBSCRIBE' || m.method === 'UNSUBSCRIBE') {
        window.__subs.push(`${m.method} ${m.params.join(',')}`);
      }
    } catch {}
    return send.call(this, text);
  };
  window.__trades = 0;
  const Native = WebSocket;
  window.__sockets = [];
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args);
      window.__sockets.push(this);
      this.addEventListener('message', (e) => {
        if (typeof e.data === 'string' && e.data.includes('@aggTrade')) {
          window.__trades++;
        }
      });
    }
  };
});

const openFlow = async () => {
  if (phone) {
    await page.click('.tabbar [data-tab="more"]');
  }
  await page.click('.side-tabs [data-pane="flow"]');
};
const snapshot = () =>
  page.evaluate(() => ({
    ladder: [...document.querySelectorAll('#flow .fl-row:not([hidden])')].map((r) => r.textContent).join(' | '),
    mid: document.querySelector('#flow .fl-mid').textContent,
    tape: [...document.querySelectorAll('#flow .fl-tape .fl-trade')].slice(0, 8).map((r) => [...r.children].map((c) => c.textContent).join(' ')).join(' | '),
    rows: document.querySelectorAll('#flow .fl-row:not([hidden])').length,
    filled: [...document.querySelectorAll('#flow .fl-row:not([hidden])')].filter((r) => r.textContent).length,
  }));
const noSideScroll = () =>
  page.evaluate(() => {
    const flow = document.querySelector('#flow');
    return document.documentElement.scrollWidth <= innerWidth && flow.scrollWidth <= flow.clientWidth;
  });

await page.goto('/?symbol=BINANCE:BTCUSDT');
await page.waitForSelector('#panes canvas');
await openFlow();
await page.waitForFunction(() => {
  const rows = [...document.querySelectorAll('#flow .fl-row:not([hidden])')];
  return rows.length && rows.every((r) => r.textContent) && document.querySelector('#flow .fl-tape .fl-trade')?.textContent;
}, null, { timeout: 20000 });
const first = await snapshot();
await driver.shot(page, 'flow-btc-first');
await page.waitForTimeout(4000);
const second = await snapshot();
await driver.shot(page, 'flow-btc-later');
out.first = first;
out.second = second;
check('ladder-changes', first.ladder !== second.ladder);
check('tape-changes', first.tape !== second.tape);
check('ladder-full', second.filled === second.rows, `${second.filled}/${second.rows}`);
check('no-horizontal-scroll', await noSideScroll());
out.stepLabels = await page.evaluate(() => [...document.querySelectorAll('#flow .fl-step option')].map((o) => o.textContent));

const measure = async (ms) => {
  await page.evaluate(() => {
    Object.assign(window.__flow, { n: 0, total: 0, max: 0, over1: 0 });
    window.__trades = 0;
    const f = (window.__frames = { n: 0, max: 0, over20: 0, last: 0, on: true });
    const tick = (t) => {
      if (f.last) {
        f.n++;
        f.max = Math.max(f.max, t - f.last);
        if (t - f.last > 20) {
          f.over20++;
        }
      }
      f.last = t;
      if (f.on) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  await page.waitForTimeout(ms);
  return page.evaluate(() => {
    const s = window.__flow;
    const f = window.__frames;
    f.on = false;
    return {
      paints: s.n, averageMs: +(s.total / s.n).toFixed(4), worstMs: +s.max.toFixed(3), paintsOver1ms: s.over1, totalMs: +s.total.toFixed(2),
      aggTradeMessages: window.__trades, frames: f.n, worstFrameGapMs: +f.max.toFixed(1), frameGapsOver20ms: f.over20,
    };
  });
};
if (!phone) {
  out.renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  out.paintLive = await measure(10000);
  await page.evaluate(() => {
    const ws = window.__sockets.find((w) => w.url.includes('stream.binance.com'));
    const price = Number(document.querySelector('#flow .fl-last').textContent.replace(/,/g, ''));
    let id = 1;
    window.__storm = setInterval(() => {
      for (let i = 0; i < 4; i++) {
        const data = { p: (price + (Math.random() - 0.5)).toFixed(2), q: (Math.random() * 3).toFixed(4), T: Date.now(), l: 9e15 + id++, m: Math.random() < 0.5 };
        ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ stream: 'btcusdt@aggTrade', data }) }));
      }
    }, 4);
  });
  out.paintStorm = await measure(10000);
  await driver.shot(page, 'flow-btc-storm');
  await page.evaluate(() => clearInterval(window.__storm));
}

await page.selectOption('#flow .fl-step', '1000');
await page.selectOption('#flow .fl-minimum', '10000');
await page.waitForTimeout(1500);
out.wide = await snapshot();
await driver.shot(page, 'flow-btc-step-1000-min-10k');
out.stored = await page.evaluate(() => [localStorage.getItem('tickr:flow:step'), localStorage.getItem('tickr:flow:minimum')]);
check('choices-stored', out.stored[0] === '1000' && out.stored[1] === '10000', String(out.stored));
await page.selectOption('#flow .fl-step', '1');
await page.selectOption('#flow .fl-minimum', '0');

const paints = () => page.evaluate(() => window.__flow.n);
const quiet = async (name) => {
  await page.waitForTimeout(800);
  const a = await paints();
  await page.waitForTimeout(2500);
  const b = await paints();
  check(name, a === b, `${b - a} paints while hidden`);
};
if (phone) {
  await page.click('.tabbar [data-tab="chart"]');
  await quiet('stops-on-sheet-closed');
  await openFlow();
} else {
  await page.click('.side-tabs [data-pane="watch"]');
  await quiet('stops-on-other-tab');
  await page.click('.side-tabs [data-pane="flow"]');
  await page.waitForTimeout(1500);
  const a = await paints();
  await page.waitForTimeout(1500);
  check('resumes-on-return', (await paints()) > a);
  await page.click('#sidebar-btn');
  await quiet('stops-on-sidebar-closed');
  await page.click('#sidebar-btn');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  await page.click('.side-tabs [data-pane="watch"]');
  await page.keyboard.press('Control+k');
  await page.waitForSelector('#palette');
  await page.keyboard.type('order flow');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  check('palette-opens-flow', await page.evaluate(() => !document.querySelector('#flow').hidden));
}
out.subs = await page.evaluate(() => window.__subs);
check('depth-unsubscribed-when-hidden', out.subs.some((s) => s.startsWith('UNSUBSCRIBE') && s.includes('btcusdt@depth@100ms')));

const cryptoProblems = [...driver.problems];
check('no-console-problems-crypto', cryptoProblems.length === 0, cryptoProblems.join(' ; '));
await page.goto('/?symbol=NASDAQ:AAPL');
await page.waitForSelector('#panes canvas');
await openFlow();
await page.waitForSelector('#flow .if-note:not([hidden])', { timeout: 10000 });
out.stock = await page.evaluate(() => ({
  symbol: document.querySelector('#symbol-label')?.textContent,
  note: document.querySelector('#flow .if-note').textContent,
  liveHidden: document.querySelector('#flow .fl-live').hidden,
}));
check('stock-shows-sentence', out.stock.liveHidden && out.stock.note.startsWith('Order flow needs'));
await driver.shot(page, 'flow-stock');
check('no-horizontal-scroll-stock', await noSideScroll());

out.stockProblems = driver.problems.slice(cryptoProblems.length);
out.evidence = driver.dir;
await driver.close();
console.log(JSON.stringify(out, null, 1));
if (fail.length) {
  console.error(`FAILED: ${fail.join(', ')}`);
  process.exit(1);
}
