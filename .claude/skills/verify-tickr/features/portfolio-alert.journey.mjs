#!/usr/bin/env node
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { launch } from '../tickr-verify.mjs';

const { values } = parseArgs({ options: { id: { type: 'string' }, profile: { type: 'string', default: 'desktop' } } });
const { profile, id } = values;
const phone = profile === 'phone';
const tradeTab = phone ? '.tabbar [data-tab="trade"]' : '.side-tabs [data-pane="trade"]';
const alertsTab = phone ? '.tabbar [data-tab="alerts"]' : '.side-tabs [data-pane="alerts"]';
const seed = { id: `seed-${profile}`, symbol: 'BINANCE:BTCUSDT', side: 'buy', qty: 2, price: 60000, time: Date.now() - 30 * 86_400_000 };

const driver = await launch({ id, profile, seedTrades: [seed] });
const { api, newPage, serverFile, shot, problems } = driver;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(test, label, ms = 45_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const found = await test();
    if (found) {
      return found;
    }
    await wait(200);
  }
  throw new Error(`timed out: ${label}`);
}

try {
  const page = await newPage();
  await page.goto('/');
  await page.waitForSelector('#panes canvas');
  await page.click(tradeTab);
  await page.click('#trade [role="tab"][data-view="portfolio"]');
  await page.waitForSelector('#portfolio [data-list=holdings] li[data-symbol="BINANCE:BTCUSDT"]');
  await until(async () => ((await api('/api/trades')).trades ?? []).some((t) => t.id === seed.id), 'seeded trade on the server');
  const dayText = await until(async () => {
    const t = await page.locator('#portfolio [data-figure=day]').textContent();
    return /\d/.test(t ?? '') ? t : null;
  }, 'day figure');
  console.log('day figure on screen:', dayText.trim());

  await page.click('#portfolio [data-section=holdings] button.pf-alert[data-act=alert]');
  const dialog = page.locator('#portfolio-alert-dialog');
  await dialog.waitFor();
  await shot(page, 'portfolio-alert-dialog');
  await dialog.locator('button[type=submit]').click();
  assert.ok(await dialog.isVisible(), 'an empty rule is refused');
  await dialog.locator('input[name=move]').fill('0.001');
  await dialog.locator('input[name=message]').fill('journey rule');
  await dialog.locator('button[type=submit]').click();
  await until(async () => !(await dialog.isVisible()), 'dialog closed');

  const rule = await until(async () => await api('/api/portfolio-alert'), 'rule on the server');
  console.log('server rule:', JSON.stringify(rule));
  assert.equal(rule.moveOver, 0.001);
  assert.equal(rule.active, true);
  const ruleFile = await serverFile('portfolio-alert.json');
  await until(() => existsSync(ruleFile), 'rule written to disk');
  assert.equal(JSON.parse(readFileSync(ruleFile, 'utf8')).moveOver, 0.001);

  await page.click(alertsTab);
  const row = page.locator('.al-list li[data-portfolio-alert]');
  await row.waitFor();
  console.log('panel row:', (await row.textContent()).replace(/\s+/g, ' ').trim());
  assert.match(await row.locator('.al-cond').textContent(), /any holding ±0\.001%/);
  await shot(page, 'portfolio-alert-row');

  const log = await until(async () => {
    const l = (await api('/api/alerts/log')) ?? [];
    const list = Array.isArray(l) ? l : (l.log ?? []);
    return list.find((e) => e.alertId === 'portfolio') ?? null;
  }, 'portfolio event in the server log');
  console.log('fired event:', JSON.stringify(log));
  assert.equal(log.symbol, 'BINANCE:BTCUSDT');
  assert.match(log.text, /^BTCUSDT [+−]\d+\.\d% today \([+−]\$[\d,]+\)$/);
  assert.equal(log.message, 'journey rule');

  const logRow = page.locator('.al-log li[data-symbol="BINANCE:BTCUSDT"]');
  await logRow.waitFor();
  console.log('log row:', (await logRow.textContent()).replace(/\s+/g, ' ').trim());
  await shot(page, 'portfolio-alert-fired');

  const eventDollars = Number(log.text.match(/\(([+−])\$([\d,]+)\)/)[2].replace(/,/g, ''));
  await page.click(tradeTab);
  const panelDay = await until(async () => {
    const t = (await page.locator('#portfolio [data-figure=day]').textContent()) ?? '';
    const m = t.replace(/,/g, '').match(/\$(\d+)\.\d\d/);
    return m && Number(m[1]) > 0 ? Number(m[1]) : null;
  }, 'panel day figure priced');
  console.log('event dollars', eventDollars, 'panel day dollars', panelDay);
  assert.ok(Math.abs(panelDay - eventDollars) <= Math.max(20, eventDollars * 0.05), 'the event counts the day as the panel does');
  await page.click(alertsTab);
  await wait(5000);
  const again = (await api('/api/alerts/log')).filter((e) => e.alertId === 'portfolio');
  assert.equal(again.length, 1, 'fires once, not on every tick');

  await row.locator('[data-act=toggle]').click();
  await until(async () => (await api('/api/portfolio-alert')).active === false, 'paused on the server');
  await row.locator('[data-act=delete]').click();
  await until(async () => (await api('/api/portfolio-alert')) === null, 'deleted on the server');
  await until(async () => (await page.locator('.al-list li[data-portfolio-alert]').count()) === 0, 'row gone');

  assert.deepEqual(problems, [], 'no console noise');
  console.log('PASS');
} finally {
  await driver.close();
}
