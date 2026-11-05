#!/usr/bin/env node
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { launch } from '../tickr-verify.mjs';

const { values } = parseArgs({ options: { id: { type: 'string' }, phone: { type: 'boolean', default: false } } });
const { id } = values;

const desktop = await launch({ id, profile: 'desktop' });
const other = values.phone ? await launch({ id, profile: 'phone' }) : desktop;
const { api } = desktop;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(test, label, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const found = await test();
    if (found) {
      return found;
    }
    await wait(100);
  }
  throw new Error(`timed out: ${label}`);
}

const settings = () => api('/api/settings');
const toasts = (page) => page.locator('.toasts .toast strong').allTextContents();
const label = (page) => page.locator('#symbol-label').textContent();

async function open(driver) {
  const page = await driver.newPage();
  await page.goto('/');
  await page.waitForSelector('#panes canvas');
  await page.waitForFunction(() => /\S/.test(document.querySelector('#symbol-label')?.textContent ?? ''));
  return page;
}

async function pickSymbol(page, ticker) {
  await page.click('#symbol-btn');
  await page.fill('#search input', ticker);
  await page.click(`#symbol-results li[data-id="BINANCE:${ticker}"]`);
  await until(async () => (await label(page)) === ticker, `${ticker} shown`);
}

try {
  const laptop = await open(desktop);
  const phone = await open(other);
  await wait(2500);
  const settled = await settings();
  const startLabel = await label(laptop);
  console.log('server version after both opened', settled.version, 'keys', Object.keys(settled.entries ?? {}));
  assert.ok(!('tickr-chart' in (settled.entries ?? {})), 'the open chart never reaches the server');

  await pickSymbol(phone, 'ETHUSDT');
  await other.shot(phone, 'phone-switched-to-eth');
  await wait(4000);
  const after = await settings();
  console.log('server version after the phone switched symbol', after.version);
  assert.equal(after.version, settled.version, 'a symbol switch changes nothing on the server');
  assert.ok(!('panes' in JSON.parse(after.entries['tickr:settings:v2'])), 'the server copy of the settings holds no panes');
  assert.deepEqual(await toasts(laptop), [], 'the laptop saw no prompt');
  assert.equal(await label(laptop), startLabel, 'the laptop still shows its own chart');
  await desktop.shot(laptop, 'laptop-undisturbed');

  const listName = `Shared ${Date.now() % 10_000}`;
  if (values.phone) {
    await phone.click('.tabbar [data-tab="watch"]');
  }
  await phone.click('[data-act=new-list]');
  await phone.fill('#prompt input', listName);
  await phone.click('#prompt button[value=ok]');
  await until(async () => JSON.stringify((await settings()).entries ?? {}).includes(listName), 'the new watchlist reached the server');
  const synced = await settings();
  console.log('server version after a new watchlist', synced.version);
  assert.ok(synced.version > after.version, 'content changes still sync');
  const prompt = await until(async () => (await toasts(laptop)).find((t) => t.includes('another device')), 'the laptop was asked to reload');
  console.log('laptop toast:', prompt);
  await desktop.shot(laptop, 'laptop-prompted-for-watchlist');
  await laptop.click('.toasts .toast');
  await laptop.waitForSelector('#panes canvas');
  await until(async () => (await laptop.locator(`.side-pane[data-pane="watch"]`).textContent()).includes(listName), 'the laptop shows the new list');
  assert.equal(await label(laptop), startLabel, 'after reloading, the laptop keeps its own chart');
  await desktop.shot(laptop, 'laptop-reloaded-own-chart-new-list');

  await laptop.reload();
  await laptop.waitForSelector('#panes canvas');
  assert.equal(await label(laptop), startLabel, 'a plain reload keeps the chart too');
  const chart = await laptop.evaluate(() => JSON.parse(localStorage.getItem('tickr-chart') ?? 'null'));
  assert.ok(chart && Array.isArray(chart.panes), 'the chart lives under tickr-chart');
  const prefs = await laptop.evaluate(() => JSON.parse(localStorage.getItem('tickr:settings:v2') ?? 'null'));
  assert.ok(prefs && !('panes' in prefs), 'the synced settings no longer hold panes');

  assert.deepEqual(desktop.problems, [], 'no console noise on desktop');
  assert.deepEqual(other.problems, [], 'no console noise on the other device');
  console.log('PASS');
} finally {
  await desktop.close();
  if (other !== desktop) {
    await other.close();
  }
}
