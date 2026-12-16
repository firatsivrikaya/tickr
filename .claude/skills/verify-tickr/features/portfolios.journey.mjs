#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { launch } from '../tickr-verify.mjs';

const { values } = parseArgs({ options: { id: { type: 'string' }, profile: { type: 'string', default: 'desktop' } } });
const { profile, id } = values;
const phone = profile === 'phone';
const tradeTab = phone ? '.tabbar [data-tab="trade"]' : '.side-tabs [data-pane="trade"]';
const DAY = 86_400_000;
const tag = `pfs-${profile}-${Date.now().toString(36)}`;
const BTC = 'BINANCE:BTCUSDT';
const ETH = 'BINANCE:ETHUSDT';
const trade = (name, symbol, side, qty, price, daysAgo) => ({ id: `${tag}-${name}`, symbol, side, qty, price, time: Date.now() - daysAgo * DAY });
const seed = [
  trade('btc', BTC, 'buy', 0.5, 60000, 40),
  trade('btc-sale', BTC, 'sell', 0.1, 65000, 20),
  trade('eth', ETH, 'buy', 2, 3000, 30),
];
const NAME = `Growth ${tag}`;

const driver = await launch({ id, profile });
const { run, api, newPage, serverFile, shot, problems } = driver;
async function post(change) {
  const res = await fetch(`http://127.0.0.1:${run.port}/api/trades`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(change),
  });
  assert.equal(res.status, 200);
}

const panel = '#portfolio';
const held = async (name) => (await api('/api/trades')).trades.find((t) => t.id === `${tag}-${name}`);

async function until(test, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const found = await test();
    if (found) {
      return found;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`timed out: ${label}`);
}

async function openPortfolio(page) {
  await page.goto('/');
  await page.waitForSelector('#panes canvas');
  await page.click(tradeTab);
  await page.click('#trade [role="tab"][data-view="portfolio"]');
  await page.locator(`${panel} [data-list=holdings] li[data-symbol="${BTC}"]`).waitFor();
}

const shown = (page) => page.locator(`${panel} .pf-pick strong`).textContent();
// A menu closes when the panel scrolls, which it does when its content shrinks.
async function pick(page, button, label) {
  const item = page.locator('.ctx-menu button', { hasText: label }).first();
  await until(async () => {
    await page.click(button);
    return item.click({ timeout: 1000 }).then(() => true, () => false);
  }, `menu item ${label}`);
}
const menu = (page, label) => pick(page, `${panel} [data-act=portfolios]`, label);
const holding = (page, symbol) => page.locator(`${panel} [data-list=holdings] li[data-symbol="${symbol}"]`);
const answer = async (page, text) => {
  await page.fill('dialog[open] .prompt-fields input', text);
  await page.click('dialog[open] button[value=ok]');
};

try {
  await post({ set: seed, remove: [] });
  const page = await newPage();
  await openPortfolio(page);
  await menu(page, 'New portfolio');
  await answer(page, NAME);
  await until(async () => (await shown(page)) === NAME, 'the new portfolio shows');
  const made = await until(async () => (await api('/api/trades')).portfolios?.find((p) => p.name === NAME), 'the portfolio reached the server');
  await shot(page, 'new-portfolio');

  await menu(page, 'My portfolio');
  await holding(page, BTC).click();
  await page.locator(`${panel} [data-section=trades] .pf-sec-title`, { hasText: 'BTCUSDT trades' }).waitFor();
  await shot(page, 'holding-tapped');
  await pick(page, `${panel} [data-act=move]`, NAME);
  await until(async () => (await held('btc')).portfolio === made.id && (await held('btc-sale')).portfolio === made.id, 'both trades moved');
  assert.equal((await held('eth')).portfolio, undefined, 'a trade nobody moved is as it was');
  await holding(page, BTC).waitFor({ state: 'detached' });

  await menu(page, 'All portfolios');
  await holding(page, BTC).waitFor();
  await holding(page, ETH).waitFor();
  await page.click(`${panel} [data-act=portfolios]`);
  await shot(page, 'picker');
  await page.keyboard.press('Escape');
  await shot(page, 'all-portfolios');

  await post({ set: [{ ...seed[0], qty: 0.6 }], remove: [] });
  assert.equal((await held('btc')).portfolio, made.id, 'a program that knows of no portfolios leaves the trade in its own');
  assert.equal((await held('btc')).qty, 0.6);

  const other = await newPage();
  await openPortfolio(other);
  await menu(other, NAME);
  await holding(other, BTC).waitFor();
  await holding(other, ETH).waitFor({ state: 'detached' });
  await shot(other, 'second-device-growth');

  await menu(page, NAME);
  await menu(page, 'Delete');
  await page.locator('.toast.undo', { hasText: /Its \d+ trades are in My portfolio/ }).waitFor();
  await shot(page, 'deleted');
  await until(async () => !(await api('/api/trades')).portfolios.some((p) => p.id === made.id), 'the delete reached the server');
  assert.ok((await held('btc')) && (await held('btc-sale')), 'its trades are still there');
  await until(async () => (await shown(other)) !== NAME, 'the other device heard');
  await holding(other, BTC).waitFor();

  await page.locator('.toast.undo', { hasText: /^Deleted/ }).locator('button').click();
  await until(async () => (await shown(page)) === NAME, 'undo shows it again');
  await until(() => readFileSync(serverFile('trades.json'), 'utf8').includes(NAME), 'trades.json holds the portfolio');

  await openPortfolio(page);
  assert.equal(await shown(page), NAME, 'the choice survives a reload');
  await shot(page, 'after-reload');
  if (!phone) {
    // From before portfolios: the trades as they were then, and nothing said of where they belong.
    const file = join(driver.dir, 'old-backup.json');
    const old = { ...seed[0], qty: 0.7 };
    const storage = { 'tickr:portfolio:trades:v1': JSON.stringify([old, seed[1]]) };
    writeFileSync(file, JSON.stringify({ format: 'tickr-backup', version: 1, created: Date.now(), storage }));
    await page.click('#snapshot-btn');
    const chooser = page.waitForEvent('filechooser');
    await page.getByText('Restore from backup…').click();
    await (await chooser).setFiles(file);
    await until(async () => (await held('btc'))?.qty === 0.7 && !(await held('eth')), 'the old backup replaced the trades');
    assert.equal((await held('btc')).portfolio, made.id, 'its trades are still in their portfolio');
    await menu(other, NAME);
    await other.locator(`${panel} [data-list=holdings] li[data-symbol="${BTC}"] .pt-main small`, { hasText: '0.6 @' }).waitFor();
    await shot(other, 'second-device-after-old-restore');

    await page.locator('.toast.undo', { hasText: /^Restored/ }).locator('button').click();
    await until(async () => (await held('btc'))?.qty === 0.6 && (await held('eth')), 'undo brought back what the restore replaced');
    assert.equal((await held('btc')).portfolio, made.id);
    await page.waitForSelector('#panes canvas');
    const download = page.waitForEvent('download');
    await page.click('#snapshot-btn');
    await page.getByText('Back up everything…').click();
    const saved = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.ok(saved.storage['tickr-portfolios'].includes(NAME), 'a new backup carries the portfolio');
  }

  await post({ set: [{ ...seed[0], portfolio: '' }], remove: [] });
  await other.locator(`${panel} .pf-short`, { hasText: 'held less than' }).waitFor();
  await shot(other, 'sale-left-short');
  assert.ok((await held('btc')) && (await held('btc-sale')), 'both trades are still there');
  assert.deepEqual(problems, [], 'no page errors or console errors');
  console.log(`PASS portfolios ${profile} portfolio=${made.id} evidence=${driver.dir}`);
} catch (err) {
  console.log(`FAIL portfolios ${profile}: ${err.message}`);
  process.exitCode = 1;
} finally {
  await driver.close();
}
