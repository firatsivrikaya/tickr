#!/usr/bin/env node
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { launch } from '../tickr-verify.mjs';

const { values } = parseArgs({ options: { id: { type: 'string' }, profile: { type: 'string', default: 'desktop' } } });
const { profile, id } = values;
const phone = profile === 'phone';
const tradeTab = phone ? '.tabbar [data-tab="trade"]' : '.side-tabs [data-pane="trade"]';
const qty = 1 + (Date.now() % 1000) / 1000;
const seed = {
  id: `seed-${profile}`,
  symbol: 'BINANCE:BTCUSDT',
  side: 'buy',
  qty: 0.5,
  price: 60000,
  time: Date.now() - 30 * 86_400_000,
};

const driver = await launch({ id, profile, seedTrades: [seed] });
const { api, newPage, serverFile, shot, problems } = driver;
const panel = '#portfolio';

async function openPortfolio(page) {
  await page.goto('/');
  await page.waitForSelector('#panes canvas');
  await page.click(tradeTab);
  await page.click('#trade [role="tab"][data-view="portfolio"]');
  await page.waitForFunction(
    (sel) => /\$[1-9]/.test(document.querySelector(sel)?.textContent ?? ''),
    `${panel} [data-figure=value]`,
  );
}

async function unfold(page, section) {
  if (await page.locator(`${panel} [data-section=${section}].collapsed`).count()) {
    await page.click(`${panel} [data-toggle=${section}]`);
  }
}

const holding = (page, symbol) => page.locator(`${panel} [data-list=holdings] li[data-symbol="${symbol}"]`);

async function tradeRow(page, tradeId) {
  await unfold(page, 'trades');
  const row = page.locator(`${panel} [data-list=trades] li[data-trade="${tradeId}"]`);
  await row.waitFor();
  await row.scrollIntoViewIfNeeded();
}

const serverTrades = async () => (await api('/api/trades')).trades;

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

try {
  const page = await newPage();
  await openPortfolio(page);
  await holding(page, seed.symbol).waitFor();
  await shot(page, 'seeded-holding');
  await until(async () => (await serverTrades()).some((t) => t.id === seed.id), 'seeded trade reached the server');

  await unfold(page, 'form');
  await page.fill(`${panel} input[name=symbol]`, 'ETHUSDT');
  await page.click(`${panel} .pf-suggest [data-pick="BINANCE:ETHUSDT"]`);
  await page.click(`${panel} .pt-fields .date-field`);
  const popup = page.locator(`${panel} .pt-fields .date-popup`);
  await popup.waitFor();
  await shot(page, 'date-popup');
  await popup.locator('[data-step="-1"]').click();
  await popup.locator('.date-grid button:not(.other)').nth(9).click();
  await page.fill(`${panel} input[name=qty]`, String(qty));
  await page.fill(`${panel} input[name=price]`, '3000');
  await page.fill(`${panel} input[name=fee]`, '1.5');
  await shot(page, 'form-filled');
  await page.click(`${panel} .pt-submit`);

  const stored = await until(async () => (await serverTrades()).find((t) => t.qty === qty), 'recorded trade reached the server');
  assert.equal(stored.symbol, 'BINANCE:ETHUSDT');
  assert.equal(stored.price, 3000);
  assert.equal(stored.fee, 1.5);
  assert.ok(stored.time < Date.now() - 86_400_000, 'the picked day reached the server');
  await holding(page, 'BINANCE:ETHUSDT').waitFor();
  await tradeRow(page, stored.id);
  await shot(page, 'recorded-trade');

  await openPortfolio(page);
  await tradeRow(page, stored.id);
  await shot(page, 'after-reload');

  const otherDevice = await newPage();
  await openPortfolio(otherDevice);
  await tradeRow(otherDevice, stored.id);
  await shot(otherDevice, 'second-device');

  await until(
    () => existsSync(serverFile('trades.json')) && readFileSync(serverFile('trades.json'), 'utf8').includes(stored.id),
    'trades.json on disk holds the recorded trade',
  );
  assert.deepEqual(problems, [], 'no page errors or console errors');

  console.log(`PASS portfolio ${profile} trade=${stored.id} evidence=${driver.dir}`);
} catch (err) {
  console.log(`FAIL portfolio ${profile}: ${err.message}`);
  process.exitCode = 1;
} finally {
  await driver.close();
}
