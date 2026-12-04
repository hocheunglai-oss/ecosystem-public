import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { packageSpcSpeedBoard } from '../scripts/package-spc-speed-board.mjs';

const account = '10000000-0000-4000-8000-000000000001';
const nextAccount = '10000000-0000-4000-8000-000000000002';
const confirmed = {
  id: '40000000-0000-4000-8000-000000000001', revision: 1, event: 'created', status: 'open', delivery: 'sent',
  buyerTrader: 'SYNTHETIC TRADER', text: 'SYNTHETIC SHIP / SG 9 DEC / *HSFO 500 MT*', updatedAt: '2026-12-04T03:00:00Z',
};

for (const [width, colorScheme] of [[320, 'dark'], [440, 'light'], [720, 'light'], [720, 'dark']]) {
  const root = await mkdtemp(join(tmpdir(), 'eco-board-chrome-'));
  const dir = join(root, 'extension');
  await packageSpcSpeedBoard(dir);
  const browser = await chromium.launchPersistentContext(join(root, 'profile'), {
    channel: 'chromium', headless: true, viewport: { width, height: 820 }, colorScheme,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
    const url = new URL('panel.html', worker.url()).href;
    let role = 'allowed', actor = account, record = { ...confirmed };
    await browser.addCookies([{ name: 'eco-test-session', value: 'synthetic', url: 'https://eco.fcuno.com', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    await browser.route('https://eco.fcuno.com/', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><html data-eco-data-mode="live"><title>ECO TEST</title></html>',
    }));
    await browser.route('https://eco.fcuno.com/api/enquiries/records?board=1', async route => {
      const headers = await route.request().allHeaders();
      assert.equal(headers['x-eco-data-mode'], 'live');
      assert.match(headers.cookie ?? '', /eco-test-session=synthetic/);
      if (role !== 'allowed') return route.fulfill({ status: role === 'signed-out' ? 401 : 403, json: { message: 'Access denied.' } });
      return route.fulfill({ json: { version: 1, account: actor, items: [record] } });
    });
    await browser.route('https://web.whatsapp.com/**', route => route.fulfill({ contentType: 'text/html', body: `
      <div id="app">
      <div id="pane-side"><div role="row"><span dir="auto" title="First Supplier">First Supplier</span></div>
      <div role="row"><span dir="auto" title="Second Supplier">Second Supplier</span></div></div>
      <div id="main"><header><span dir="auto" title="First Supplier">First Supplier</span></header></div></div>
      <script>document.querySelectorAll('[role=row]').forEach(row => row.onclick = () => {
        document.querySelector('#main header').replaceChildren(row.firstElementChild.cloneNode(true));
      });</script>` }));
    const eco = await browser.newPage();
    await eco.goto('https://eco.fcuno.com/');
    const whatsApp = await browser.newPage();
    if (width === 720) await whatsApp.setViewportSize({ width: 1440, height: 820 });
    await whatsApp.goto('https://web.whatsapp.com/');
    const dock = whatsApp.locator('iframe[title="ECO SPC Speed Board"]');
    await expect(dock).toBeVisible();
    const embedded = whatsApp.frameLocator('iframe[title="ECO SPC Speed Board"]');
    await expect(embedded.getByRole('list', { name: 'Singapore enquiries' })).toContainText('SYNTHETIC SHIP');
    if (width === 720) {
      const [dockBox, chatBox, left, right] = await Promise.all([
        dock.boundingBox(), whatsApp.locator('#app').boundingBox(),
        embedded.getByRole('region', { name: 'WhatsApp chat shortcuts' }).boundingBox(),
        embedded.getByRole('region', { name: 'ENQUIRIES', exact: true }).boundingBox(),
      ]);
      assert.ok(dockBox && chatBox && left && right);
      assert.equal(dockBox.width, 720);
      assert.equal(left.width, 360);
      assert.equal(right.width, 360);
      assert.ok(chatBox.x + chatBox.width <= dockBox.x + 1 && left.x + left.width <= right.x && left.y === right.y);
      if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) {
        await mkdir(process.env.ECO_SPEED_BOARD_UI_OUTPUT, { recursive: true });
        await dock.screenshot({ path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, `docked-${colorScheme}.png`) });
      }
    }
    await embedded.getByRole('button', { name: 'Close board' }).click();
    await expect(dock).toHaveCount(0);
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
      await chrome.tabs.sendMessage(tab.id, { action: 'toggle-board' });
    });
    await expect(dock).toBeVisible();
    await embedded.getByRole('button', { name: 'Close board' }).click();
    await expect(dock).toHaveCount(0);
    const panel = await browser.newPage();
    await panel.goto(url);
    await expect(panel.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const copySelected = panel.getByRole('button', { name: 'COPY SELECTED', exact: true });
    await expect(copySelected).toHaveCSS('border-radius', '999px');
    await expect(copySelected).toHaveCSS('background-color', colorScheme === 'dark' ? 'rgb(242, 242, 247)' : 'rgb(37, 37, 37)');
    // Test the same extension page directly to cover small layout widths and clipboard behavior.
    await panel.evaluate(() => {
      const tabs = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = ({ url }) => tabs({ url });
      navigator.clipboard.writeText = async text => { window.testClipboard = text; };
    });
    const update = () => panel.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(panel.getByRole('list', { name: 'Singapore enquiries' })).toContainText('SYNTHETIC SHIP');
    const [shortcuts, enquiries] = await Promise.all([
      panel.getByRole('region', { name: 'WhatsApp chat shortcuts' }).boundingBox(),
      panel.getByRole('region', { name: 'ENQUIRIES', exact: true }).boundingBox(),
    ]);
    assert.ok(shortcuts && enquiries);
    assert.ok(width >= 520 ? shortcuts.x + shortcuts.width <= enquiries.x && shortcuts.y === enquiries.y
      : enquiries.x === shortcuts.x && enquiries.y < shortcuts.y);
    await panel.evaluate(() => {
      window.testSendMessage = chrome.tabs.sendMessage.bind(chrome.tabs);
      chrome.tabs.sendMessage = (id, message) => message.action === 'feed'
        ? Promise.reject(new Error('Receiving end does not exist.')) : window.testSendMessage(id, message);
    });
    await update();
    await expect(panel.locator('#connection')).toHaveText('REOPEN ECO TO CONNECT');
    await expect(panel.getByText('SYNTHETIC SHIP', { exact: false })).toHaveCount(0);
    await panel.evaluate(() => { chrome.tabs.sendMessage = window.testSendMessage; });
    await eco.reload();
    await expect(panel.getByRole('list', { name: 'Singapore enquiries' })).toContainText('SYNTHETIC SHIP');
    await panel.getByText('OPENING TEMPLATE').click();
    await panel.getByRole('textbox', { name: 'Opening template' }).fill('Please quote');
    await panel.getByRole('checkbox', { name: 'INCLUDE TEMPLATE' }).check();
    await panel.getByRole('button', { name: /^Select SYNTHETIC SHIP/ }).click();
    await expect(panel.locator('.enquiry-card')).toHaveAttribute('data-selected', 'true');
    await panel.getByRole('button', { name: 'COPY SELECTED (1)', exact: true }).click();
    await expect(panel.locator('#copy-status')).toHaveText('COPIED');
    assert.equal(await panel.evaluate(() => window.testClipboard), 'Please quote\n\n' + confirmed.text);
    record = { ...record, revision: 2, event: 'amend', text: 'SYNTHETIC SHIP / SG 10 DEC / *HSFO 650 MT*' };
    await panel.getByRole('button', { name: 'COPY SELECTED (1)', exact: true }).click();
    await expect(panel.locator('#copy-status')).toHaveText('ENQUIRY CHANGED. SELECT AGAIN.');
    await expect(panel.getByRole('button', { name: 'COPY SELECTED', exact: true })).toBeDisabled();
    await expect(panel.getByText('AMENDED', { exact: false })).toBeVisible();
    await panel.getByRole('button', { name: 'HIDE', exact: true }).click();
    await expect(panel.getByText('SYNTHETIC SHIP', { exact: false })).toHaveCount(0);
    await panel.getByRole('button', { name: 'SHOW HIDDEN', exact: true }).click();
    await panel.getByRole('button', { name: 'RESTORE', exact: true }).click();

    const supplier = panel.getByRole('list', { name: 'Supplier chats' });
    await panel.getByRole('button', { name: 'ADD AS SUPPLIER', exact: true }).click();
    await expect(supplier.getByRole('button', { name: 'First Supplier', exact: true })).toBeVisible();
    await supplier.locator('summary[aria-label="Manage First Supplier"]').click();
    await expect(supplier.getByRole('button', { name: 'OPEN & COPY' })).toBeDisabled();
    await supplier.getByRole('button', { name: 'RENAME', exact: true }).click();
    await supplier.getByRole('textbox', { name: 'Chat name', exact: true }).fill('First shortcut');
    await supplier.getByRole('button', { name: 'SAVE', exact: true }).click();
    await whatsApp.getByText('Second Supplier', { exact: true }).click();
    await panel.getByRole('button', { name: 'ADD AS SUPPLIER', exact: true }).click();
    await supplier.locator('summary[aria-label="Manage Second Supplier"]').click();
    await supplier.getByRole('button', { name: 'Move Second Supplier up', exact: true }).click();
    await expect(supplier.getByRole('listitem').first()).toContainText('Second Supplier');
    await panel.getByRole('button', { name: /^Select SYNTHETIC SHIP/ }).click();
    await supplier.locator('summary[aria-label="Manage First shortcut"]').click();
    await supplier.getByRole('button', { name: 'OPEN & COPY' }).click();
    await expect(whatsApp.locator('#main header')).toHaveText('First Supplier');
    await expect(panel.locator('#copy-status')).toHaveText('COPIED');
    assert.equal(await panel.evaluate(() => window.testClipboard), 'Please quote\n\n*AMENDED*\n' + record.text);
    assert.ok(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) {
      await mkdir(process.env.ECO_SPEED_BOARD_UI_OUTPUT, { recursive: true });
      await panel.screenshot({ path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, `board-${width}-${colorScheme}.png`) });
    }
    actor = nextAccount;
    await update();
    await expect(supplier.getByRole('listitem')).toHaveCount(0);
    await eco.evaluate(() => { document.documentElement.dataset.ecoDataMode = 'test'; });
    await update();
    await expect(panel.locator('#connection')).toHaveText('OPEN THE LIVE ECO WORKSPACE');
    await eco.evaluate(() => { document.documentElement.dataset.ecoDataMode = 'live'; });
    role = 'signed-out';
    await update();
    await expect(panel.locator('#connection')).toHaveText('SIGN IN TO ECO');
    await expect(panel.getByText('SYNTHETIC SHIP', { exact: false })).toHaveCount(0);
    console.log('PASS SPC speed board', width, colorScheme);
  } finally {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  }
}
