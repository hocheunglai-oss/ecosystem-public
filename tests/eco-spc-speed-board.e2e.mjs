import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { packageSpcSpeedBoard } from '../scripts/package-spc-speed-board.mjs';

const actor = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const record = (n, ship, extra = {}) => ({
  id: '40000000-0000-4000-8000-00000000000' + n,
  key: String(n).repeat(32),
  revision: 1,
  event: 'created',
  eventRevision: 0,
  status: 'open',
  delivery: 'sent',
  buyerTrader: 'TEST TRADER',
  createdAt: '2026-11-20T02:00:00Z',
  updatedAt: '2026-11-20T02:00:00Z',
  canReply: true,
  text: ship + ' (9876543) / SG 9 DEC / VLSFO 90 MT',
  previousText: '',
  ...extra,
});
const waHtml = `<!doctype html><style>body{margin:0}#side{width:40%}#main{min-height:120px}footer {display:flex;align-items:center} [contenteditable]{min-width:160px;min-height:28px;white-space:pre-wrap}button{min-height:28px}</style>
<div id="app"><div id="side"><input aria-label="Search"><div id="pane-side"></div></div><div id="main"><header></header><div id="messages"></div>
<footer><div role="textbox" contenteditable="true"></div><button aria-label="Send">Send</button></footer></div></div>
<script>
const box=document.querySelector('footer div'), header=document.querySelector('header'), pane=document.querySelector('#pane-side'), search=document.querySelector('input');
window.sent=[];const drafts={};let current='';
function select(name){drafts[current]=box.innerText;current=name;header.replaceChildren(); const title=document.createElement('span');title.dir='auto'; title.title=name;title.textContent=name;header.append(title);box.setAttribute('aria-label','Type a message to group '+name);box.innerText=drafts[name]||'';search.value='';rows();}
function rows(){pane.replaceChildren();let duplicateVisible=false;for(const name of ['Test Supplier A','Test Supplier B','Buyer Desk','Duplicate Group','Duplicate Group']){
 const visibleWithoutSearch=name.startsWith('Test Supplier')||(name==='Duplicate Group'&&!duplicateVisible);
 if(name==='Duplicate Group')duplicateVisible=true;
 if(search.value?!name.includes(search.value):!visibleWithoutSearch)continue;
 const row=document.createElement('div');row.setAttribute('role','row');const s=document.createElement('span');s.dir='auto';s.title=name;s.textContent=name;row.append(s);
 if(name==='Test Supplier A'){const count=document.createElement('span');count.setAttribute('aria-label','3 unread messages');count.textContent='3';row.append(count);}
 row.onclick=e=>{if(e.isTrusted)select(name)};pane.append(row);}}
search.oninput=rows;select('Test Supplier A');
document.querySelector('footer button').onclick=e=>{if(!e.isTrusted)return;window.sent.push({name:current,text:box.innerText});const n=document.createElement('div');n.className='message-out';const b=document.createElement('span');b.className='selectable-text';b.innerText=box.innerText;n.append(b);if(!window.withholdReceipt)document.querySelector('#messages').append(n);box.innerText='';};
</script>`;
for (const [width, colorScheme] of [
  [320, 'dark'],
  [390, 'light'],
  [1440, 'light'],
  [1440, 'dark'],
]) {
  const local = await mkdtemp(join(tmpdir(), 'eco-supplier-board-')),
    dir = join(local, 'extension');
  await packageSpcSpeedBoard(dir);
  const browser = await chromium.launchPersistentContext(join(local, 'profile'), {
    channel: 'chromium',
    headless: true,
    viewport: { width, height: 820 },
    colorScheme,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
  try {
    const worker = browser.serviceWorkers()[0] || (await browser.waitForEvent('serviceworker'));
    let account = actor,
      role = 401,
      minimum = '1.1.0',
      token = 'a'.repeat(32),
      routeName = 'Buyer Desk';
    const records = [
      record(1, 'TEST FIRST'),
      record(2, 'TEST NEXT'),
      record(3, 'TEST FIRST'),
      record(4, 'TEST AMENDED', {
        event: 'amend',
        eventRevision: 2,
        revision: 2,
        previousText: 'TEST AMENDED (9876543) / SG 8 DEC / VLSFO 75 MT',
      }),
    ];
    const reads = { full: 0, delta: 0, details: 0 };
    await browser.route('https://spc.fcuno.com/api/market/brent', (r) =>
      r.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: {
          crude: {
            source: 'ICE',
            verified: true,
            contract: 'Jan27',
            price: 71,
            change: 1,
            changePercent: 1.4,
            delayedMinutes: 15,
            updatedAt: new Date().toISOString(),
            points: [70, 70.5, 70.2, 71],
          },
        },
      }),
    );
    await browser.addCookies([
      {
        name: 'eco-test-session',
        value: 'synthetic',
        url: 'https://eco.fcuno.com',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    await browser.route('https://eco.fcuno.com/', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: '<html data-eco-data-mode="live"><title>Synthetic ECO</title></html>',
      }),
    );
    await browser.route('https://eco.fcuno.com/api/enquiries/records?*', async (r) => {
      const q = new URL(r.request().url()).searchParams,
        headers = await r.request().allHeaders();
      assert.equal(q.get('board'), '2');
      assert.equal(headers['x-eco-data-mode'], 'live');
      assert.match(headers.cookie, /eco-test-session=synthetic/);
      if (role !== 200) return r.fulfill({ status: role, json: {} });
      let data = { version: 2, minimumExtensionVersion: minimum, account, token };
      if (q.has('reply')) data.group = routeName;
      else if (q.has('ids')) {
        reads.details++;
        data.items = records.filter((i) => q.get('ids').split(',').includes(i.id));
      } else if (q.has('token')) {
        reads.delta++;
        if (q.get('token') !== token) data.index = records.map((i) => [i.id, i.key]);
      } else {
        reads.full++;
        data.items = records;
      }
      return r.fulfill({ json: data });
    });
    await browser.route('https://web.whatsapp.com/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: waHtml }),
    );
    const eco = await browser.newPage();
    await eco.goto('https://eco.fcuno.com/');
    const wa = await browser.newPage();
    await wa.goto('https://web.whatsapp.com/');
    await wa.bringToFront();
    const dock = wa.locator('#eco-spc-dock'),
      board = wa.frameLocator('#eco-spc-dock');
    const row = (n) => board.locator('[data-id="' + records[n - 1].id + '"]');
    const feed = board.getByRole('list', { name: 'Singapore enquiries' });
    await expect(board.locator('#connection')).toContainText('SIGN IN TO ECO');
    role = 200;
    await expect(feed).toContainText('TEST FIRST');
    await expect(row(1)).toContainText('DUPLICATE');
    await board.getByRole('button', { name: 'ADD AS SUPPLIER' }).click();
    await expect(board.locator('#supplier')).toContainText('Test Supplier A');
    await expect(board.locator('#supplier .badge')).toHaveText('3');
    const frame = wa.frames().find((f) => f.url().includes('panel.html'));
    assert.ok(await frame.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth));
    if (width === 1440) {
      const l = await board.locator('#chats').boundingBox(),
        r = await board.locator('#enquiries').boundingBox();
      assert.equal(l.width, 360);
      assert.equal(r.width, 360);
      assert.equal(l.y, r.y);
      assert.equal(l.x + l.width, r.x);
    }
    if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) {
      await mkdir(process.env.ECO_SPEED_BOARD_UI_OUTPUT, { recursive: true });
      await dock.screenshot({
        path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, 'board-' + width + '-' + colorScheme + '.png'),
      });
    }
    await board.getByRole('button', { name: 'Collapse board' }).click();
    await expect(dock).toBeHidden();
    await wa.getByRole('button', { name: 'Open ECO SPC Speed Board' }).click();
    await expect(feed).toBeVisible();
    if (width === 1440) {
      const manage = board.getByRole('button', { name: 'Manage Test Supplier A' });
      await manage.click();
      await board.getByRole('button', { name: 'RENAME', exact: true }).click();
      await board.getByRole('textbox', { name: 'Chat name' }).fill('Morning Desk');
      await board.getByRole('button', { name: 'SAVE', exact: true }).click();
      await board.getByRole('button', { name: 'Manage Morning Desk' }).dragTo(board.locator('#buyer'));
      await expect(board.locator('#buyer .chat')).toContainText('Morning Desk');
      await board.getByRole('button', { name: 'Manage Morning Desk' }).press('Alt+ArrowLeft');
      await expect(board.locator('#supplier .chat')).toContainText('Morning Desk');
      await board.getByLabel('USE TEMPLATE').check();
      await row(1).locator('.pick').click();
      await row(2).locator('.pick').click();
      await expect(board.locator('#send')).toHaveText('SEND TEMP & 2 ENQS');
      await row(1).dragTo(board.locator('#supplier .chat'));
      await expect.poll(() => wa.evaluate(() => window.sent.length)).toBe(1);
      const [sent] = await wa.evaluate(() => window.sent);
      assert.equal(sent.name, 'Test Supplier A');
      assert.match(sent.text, /Good day,[\s\S]*TEST FIRST[\s\S]*TEST NEXT/);
      await row(4).locator('.pick').click();
      await expect(board.locator('#send')).toHaveText('SEND 1 ENQ');
      await board.locator('#send').click();
      await expect.poll(() => wa.evaluate(() => window.sent.length)).toBe(2);
      assert.match(
        (await wa.evaluate(() => window.sent))[1].text,
        /^DATE \/ QUANTITY AMENDED\n.*SG \*9 DEC\* \/ VLSFO \*90 MT\*$/,
      );
      await row(4).getByRole('button', { name: 'Acknowledge amendment' }).click();
      await expect(row(4)).toHaveAttribute('data-amended', 'false');
      await row(2).locator('.arrow').click();
      await expect(wa.locator('#main header')).toHaveText('Buyer Desk');
      await expect(wa.locator('footer [contenteditable=true]')).toContainText('*TEST NEXT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      assert.ok(
        await wa
          .locator('footer [contenteditable=true]')
          .evaluate((el) => el.innerText.startsWith('*TEST NEXT') && el.innerText.endsWith('\n')),
      );
      await row(1).locator('.arrow').click();
      await expect(board.locator('#send-status')).toContainText('EXISTING WHATSAPP DRAFT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      routeName = 'Duplicate Group';
      await row(1).locator('.arrow').click();
      await expect(board.locator('#send-status')).toContainText('MORE THAN ONE CHAT');
      await wa.evaluate(() => select('Duplicate Group'));
      await row(1).locator('.arrow').click();
      await expect(board.locator('#send-status')).toContainText('MORE THAN ONE CHAT');
      await expect(wa.locator('footer [contenteditable=true]')).toBeEmpty();
      await board.getByRole('button', { name: 'ADD AS BUYER' }).click();
      await row(3).dragTo(board.locator('#buyer .chat'));
      await expect(board.locator('#send-status')).toContainText('MORE THAN ONE CHAT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      records[0] = { ...records[0], revision: 2, key: 'b'.repeat(32), status: 'cancelled' };
      token = 'c'.repeat(32);
      await expect(row(1)).toContainText('CANCELLED');
      await expect(row(1).locator('.pick')).toBeDisabled();
      assert.ok(reads.delta > 0 && reads.details > 0);
      await row(3).getByRole('button', { name: 'HIDE', exact: true }).click();
      await expect(row(3)).toHaveCount(0);
      await board.getByRole('button', { name: 'SHOW HIDDEN' }).click();
      await row(3).getByRole('button', { name: 'RESTORE' }).click();
      await expect(row(3)).toBeVisible();
      const supplier = board.locator('#supplier .chat');
      await row(3).dragTo(supplier);
      await expect(board.locator('#send-status')).toHaveText('SENT');
      await row(3).locator('.pick').click();
      await board.locator('#send').click();
      await expect(board.locator('#send-status')).toContainText('CHECK WHATSAPP FOR THE PREVIOUS SEND');
      const count = await wa.evaluate(() => window.sent.length);
      // The original SPC deliberate-repeat interval is 2.5 seconds.
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await board.locator('#send').click();
      await expect(board.locator('#send-status')).toHaveText('SENT');
      assert.equal(await wa.evaluate(() => window.sent.length), count + 1);
      await wa.evaluate(() => {
        window.withholdReceipt = true;
      });
      await row(2).dragTo(supplier);
      await expect(board.locator('#send-status')).toHaveText('CHECK WHATSAPP FOR DELIVERY');
      await row(2).dragTo(supplier);
      await expect(board.locator('#send-status')).toHaveText('CHECK WHATSAPP FOR THE PREVIOUS SEND');
      assert.equal(await wa.evaluate(() => window.sent.length), count + 2);
    }
    minimum = '2.0.0';
    await expect(board.locator('#connection')).toHaveAttribute('data-warning', 'update');
    await board.getByRole('button', { name: 'Collapse board' }).click();
    await expect(wa.getByRole('button', { name: 'Open ECO SPC Speed Board' })).toHaveText('!');
    minimum = '1.1.0';
    await wa.getByRole('button', { name: 'Open ECO SPC Speed Board' }).click();
    await expect(feed).toBeVisible();
    await eco.evaluate(() => (document.documentElement.dataset.ecoDataMode = 'test'));
    await expect(board.locator('#connection')).toContainText('LIVE ECO');
    await expect(feed).toBeHidden();
    role = 403;
    await eco.evaluate(() => (document.documentElement.dataset.ecoDataMode = 'live'));
    await expect(board.locator('#connection')).toContainText('ACCESS REQUIRED');
    role = 200;
    account = other;
    await expect(feed).toBeVisible();
    await expect(board.locator('#supplier .chat')).toHaveCount(0);
    console.log('PASS', width, colorScheme, reads);
  } finally {
    await browser.close();
    await rm(local, { recursive: true, force: true });
  }
}
