import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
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
  replyScope: 'a'.repeat(32),
  text: ship + ' (9876543) / SG 9 DEC / VLSFO 90 MT',
  previousText: '',
  ...extra,
});
const waHtml = `<!doctype html><style>body{margin:0}#side{width:40%}#main{min-height:120px}footer {display:flex;align-items:center} [contenteditable]{min-width:160px;min-height:28px;white-space:pre-wrap}button{min-height:28px}</style>
<div id="app"><div id="side"><input aria-label="Search"><div id="pane-side"></div></div><div id="main"><header></header><div id="messages"></div>
<footer><div data-testid="conversation-compose-box-input"><div role="textbox" contenteditable="true"></div></div><button aria-label="Schedule message">Schedule</button><button title="Send"><span data-icon="wds-ic-send-filled">Send</span></button></footer></div></div>
<script>
const box=document.querySelector('footer [contenteditable]'), header=document.querySelector('header'), pane=document.querySelector('#pane-side'), search=document.querySelector('input');
window.sent=[];const drafts={};let current='';
function select(name){drafts[current]=box.innerText;current=name;header.replaceChildren(); const title=document.createElement('span');title.dir='auto'; title.title=name;title.textContent=name;header.append(title);box.setAttribute('aria-label','Type a message to group '+name);box.innerText=drafts[name]||'';search.value='';rows();}
function rows(){pane.replaceChildren();let duplicateVisible=false;for(const name of ['Test Supplier A','Test Supplier B','Buyer Desk','Duplicate Group','Duplicate Group']){
 const visibleWithoutSearch=name.startsWith('Test Supplier')||(name==='Duplicate Group'&&!duplicateVisible);
 if(name==='Duplicate Group')duplicateVisible=true;
 if(search.value?!name.includes(search.value):!visibleWithoutSearch)continue;
 const row=document.createElement('div');row.setAttribute('role','row');const s=document.createElement('span');s.dir='auto';s.title=name;s.textContent=name;row.append(s);
 if(name==='Test Supplier A'){const count=document.createElement('span');count.setAttribute('aria-label','3 unread messages');count.textContent='3';row.append(count);}
 row.onclick=e=>{if(e.isTrusted)setTimeout(()=>select(name),window.openDelay||0)};pane.append(row);}}
search.oninput=rows;select('Test Supplier A');
// A rich composer can keep just the first line of native multiline typing.
// Its plain-text paste handler can render a little later.
window.pastes=[];
box.addEventListener('beforeinput', e=>{
  if(window.richEditor && e.inputType==='insertText' && e.data?.includes('\\n')){
    e.preventDefault();
    document.execCommand('insertText',false,e.data.split('\\n')[0]);
  }
});
box.addEventListener('paste',e=>{
  e.preventDefault();
  const text=e.clipboardData.getData('text/plain');
  window.pastes.push(text);
  if(window.richEditor==='ignore')return;
  const insert=()=>document.execCommand('insertText',false,text);
  if(window.richEditor)setTimeout(insert,60);
  else insert();
});
const sendButton=document.querySelector('footer [title="Send"]');
box.oninput=()=>{sendButton.disabled=true;clearTimeout(window.enableSend);window.enableSend=setTimeout(()=>{sendButton.disabled=false},350)};
document.querySelector('[aria-label="Schedule message"]').onclick=()=>window.scheduled=true;
document.querySelector('footer [title="Send"]').onclick=e=>{if(!e.isTrusted)return;window.sent.push({name:current,text:box.innerText});const n=document.createElement('div');n.className='message-out';n.dataset.id='true_TEST_'+window.sent.length;const b=document.createElement('span');b.className='selectable-text';b.innerText=box.innerText;n.append(b);if(!window.withholdReceipt)document.querySelector('#messages').append(n);else{const log=document.querySelector('#messages');log.replaceChildren(...[...log.children].map(row=>row.cloneNode(true)))}box.innerText='';};
</script>`;
for (const [width, colorScheme] of [
  [320, 'light'],
  [320, 'dark'],
  [390, 'light'],
  [390, 'dark'],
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
    let delayDetails, account = actor,
      role = 401,
      minimum = '1.1.0',
      token = 'a'.repeat(32),
      routeName = 'Buyer Desk';
    const records = [
      record(1, 'TEST FIRST', { delivery: 'manual_review' }),
      record(2, 'TEST NEXT', { text: 'TEST NEXT (9876543) / SG 9 DEC / VLSFO 95 MT', createdAt: '2026-11-19T00:00:00Z' }),
      record(3, 'TEST FIRST', { createdAt: '2026-11-18T00:00:00Z' }),
      record(4, 'TEST AMENDED', {
        event: 'amend',
        eventRevision: 2,
        revision: 2,
        previousText: 'TEST AMENDED (9876543) / SG 8 DEC / VLSFO 75 MT',
      }),
      record(5, 'PREVIOUSLY REMOVED'),
      ...['stem', 'lost', 'postponed', 'cancelled'].map((status, i) =>
        record(6 + i, 'TEST ' + status.toUpperCase(), { status, createdAt: '2026-12-05T09:15:00Z' })),
    ];
    await worker.evaluate(
      ({ actor, id }) =>
        chrome.storage.local.set({
          ['eco-spc-speed-board:' + actor]: { hidden: [id], start: Date.now() },
        }),
      { actor, id: records[4].id },
    );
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
        assert.ok(q.get('ids').split(',').length <= 50);
        reads.details++;
        if (delayDetails) await delayDetails;
        data.items = records.filter((i) => q.get('ids').split(',').includes(i.id));
      } else if (q.has('token')) {
        reads.delta++;
        if (q.get('token') !== token) data.index = (q.get('all') === '1' ? records : records.slice(0, 250)).map((i) => [i.id, i.key]);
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
    const detectVersion = () => eco.evaluate(() => {
      const replies = [];
      const collect = e => replies.push(JSON.parse(e.detail));
      document.addEventListener('eco-speed-board-version', collect);
      document.dispatchEvent(new Event('eco-speed-board-check'));
      document.removeEventListener('eco-speed-board-version', collect);
      return replies;
    });
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    await expect.poll(detectVersion).toEqual([{ id: new URL(worker.url()).hostname, version: manifest.version }]);
    const wa = await browser.newPage();
    await wa.goto('https://web.whatsapp.com/');
    await wa.bringToFront();
    const dock = wa.locator('#eco-spc-dock'),
      board = wa.frameLocator('#eco-spc-dock');
    const row = (n) => board.locator('[data-id="' + records[n - 1].id + '"]');
    const feed = board.getByRole('list', { name: 'Singapore enquiries' });
    const sync = board.locator('#sync');
    const reconnect = board.getByRole('button', { name: /RECONNECT/ });
    await expect(sync).toHaveAttribute('title', 'SIGN IN TO ECO');
    await expect(board.locator('#state')).toHaveText('OFFLINE');
    await expect(board.locator('#connection')).toBeHidden();
    await expect(reconnect).toBeVisible();
    assert.ok(await board.locator('header').evaluate(el => el.scrollWidth <= el.clientWidth));
    if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) {
      await mkdir(process.env.ECO_SPEED_BOARD_UI_OUTPUT, { recursive: true });
      await board.locator('header').screenshot({
        path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, 'offline-' + width + '-' + colorScheme + '.png'),
      });
    }
    if (width === 1440 && colorScheme === 'light') {
      const count = browser.pages().length;
      await reconnect.click();
      await expect.poll(() => eco.evaluate(() => document.visibilityState)).toBe('visible');
      assert.equal(browser.pages().length, count);
      await wa.bringToFront();
    }
    role = 200;
    await expect(feed).toContainText('TEST FIRST');
    await expect(board.locator('#state')).toHaveText('ONLINE');
    await expect(sync).toHaveText('ONLINE', { useInnerText: true });
    await expect(reconnect).toHaveCount(0);
    await expect(board.locator('#state')).toHaveCSS('font-size', '14px');
    assert.ok(await board.locator('#sync').evaluate(el =>
      el.clientWidth >= el.scrollWidth && el.offsetHeight >= (matchMedia('(max-width: 760px), (pointer: coarse)').matches ? 44 : 36)));
    assert.ok(await board.locator('header').evaluate(el => el.scrollWidth <= el.clientWidth));
    if (width === 1440 && colorScheme === 'light') {
      // Simulate an extension update leaving a tab without the content script.
      // Use the real browser tab reload and keep WhatsApp in the foreground.
      const pageCount = browser.pages().length;
      let navigations = 0;
      eco.on('framenavigated', frame => { if (frame === eco.mainFrame()) navigations++; });
      await worker.evaluate(() => {
        const send = chrome.tabs.sendMessage.bind(chrome.tabs);
        chrome.tabs.sendMessage = (id, msg, opts) => msg.action === 'board-presence'
          ? Promise.reject(Error('No receiver')) : send(id, msg, opts);
        chrome.tabs.onUpdated.addListener(function restored(id, change, tab) {
          if (change.status !== 'loading' || !tab.url?.startsWith('https://eco.fcuno.com/')) return;
          chrome.tabs.sendMessage = send;
          chrome.tabs.onUpdated.removeListener(restored);
        });
      });
      await sync.click();
      await expect(sync).toHaveAttribute('title', 'REFRESH ECO TAB');
      await expect(board.locator('#state')).toHaveText('OFFLINE');
      await expect(board.locator('#connection')).toBeHidden();
      await expect(feed).toBeHidden();
      assert.equal(navigations, 0);
      await reconnect.click();
      await expect.poll(() => navigations).toBe(1);
      await expect(sync).toHaveText('ONLINE', { useInnerText: true, timeout: 10000 });
      await expect(feed).toBeVisible();
      assert.equal(await wa.evaluate(() => document.visibilityState), 'visible');
      assert.equal(browser.pages().length, pageCount);
      // A more recently used non-live tab must not hide the working session.
      const stale = await browser.newPage();
      await stale.goto('https://eco.fcuno.com/');
      await stale.evaluate(() => { document.documentElement.dataset.ecoDataMode = 'test'; });
      await wa.bringToFront();
      const count = reads.delta;
      await board.locator('#sync').click();
      await expect.poll(() => reads.delta).toBeGreaterThan(count);
      await expect(feed).toBeVisible();
      assert.equal(navigations, 1);
      await stale.close();
      const tabsBefore = browser.pages().length;
      await wa.evaluate(() => document.getElementById('eco-spc-dock').remove());
      await expect(feed).toBeVisible();
      await expect(wa.locator('#eco-spc-dock')).toHaveCount(1);
      await expect(wa.locator('#eco-spc-open')).toHaveCount(1);
      assert.equal(browser.pages().length, tabsBefore);
      role = 503;
      await board.locator('#sync').click();
      await expect(board.locator('#state')).toHaveText('OFFLINE');
      await expect(board.locator('#connection')).toBeHidden();
      await expect(feed).toBeHidden();
      role = 200;
      await expect(board.locator('#state')).toHaveText('ONLINE');
      await expect(feed).toBeVisible();
      await browser.setOffline(true);
      await expect(board.locator('#state')).toHaveText('OFFLINE');
      await expect(feed).toBeHidden();
      await browser.setOffline(false);
      await expect(feed).toBeVisible();
      await expect(board.locator('#state')).toHaveText('ONLINE');
    }
    await expect(row(1)).toContainText('DUP-EXACT');
    await expect(row(2)).toContainText('DUP-PARTIAL');
    await expect(row(5)).toHaveCount(0);
    await expect(feed.locator('.record').first()).toHaveAttribute('data-id', records[0].id);
    await expect(board.locator('body')).toHaveCSS('background-color', 'rgb(238, 242, 245)');
    await expect(board.locator('header')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(board.locator('header')).toHaveCSS('border-bottom-width', '0px');
    assert.ok(await board.locator('.logo').evaluate(img => img.naturalWidth > 0));
    assert.equal(await row(1).locator('.arrow').evaluate(el => getComputedStyle(el, '::before').backgroundColor), 'rgb(29, 170, 97)');
    const statuses = feed.locator('.meta .outcome');
    await expect(statuses).toHaveText(['STEM', 'LOST', 'POSTPONED', 'CANCELLED']);
    assert.deepEqual(await statuses.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).color)),
      ['rgb(6, 112, 71)', 'rgb(180, 56, 66)', 'rgb(138, 97, 0)', 'rgb(86, 101, 115)']);
    await expect(feed.locator('[data-closed="true"] .arrow')).toHaveCount(0);
    await expect(feed.locator('[data-closed="true"] .pick:disabled')).toHaveCount(4);
    await expect(row(4).locator('.change-heading')).toHaveText('AMENDED (ETA, VLSFO QUANTITY)');
    await expect(row(4).locator('.changed')).toHaveText(['9 DEC','90 MT']);
    const bg = n => row(n).evaluate(el => getComputedStyle(el).backgroundColor);
    await row(2).click({ position: { x: 4, y: 5 } });
    await expect(row(2).locator('.pick')).toHaveAttribute('aria-pressed', 'true');
    await row(2).locator('.meta').click();
    await expect(row(2).locator('.pick')).toHaveAttribute('aria-pressed', 'false');
    const green = await bg(1);
    const red = await bg(4);
    assert.equal(await row(6).evaluate(el => getComputedStyle(el,'::before').borderTopWidth), '1px');
    await expect(row(1)).toHaveAttribute('data-new','true');
    await row(1).locator('.pick').click();
    await expect(row(1)).toHaveAttribute('data-new','false');
    const blue = await bg(1);
    await row(1).locator('.pick').click();
    const seen = await bg(1);
    assert.equal(new Set([green, red, blue, seen, await bg(6)]).size, 5);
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
    {
      const manage = board.getByRole('button', { name: 'Manage Test Supplier A' });
      await manage.click();
      await board.getByRole('button', { name: 'RENAME', exact: true }).click();
      await expect(board.getByRole('button', { name: 'SAVE', exact: true })).toHaveCSS(
        'white-space',
        'nowrap',
      );
      await expect(board.getByRole('button', { name: 'CANCEL', exact: true })).toHaveCSS(
        'white-space',
        'nowrap',
      );
      assert.ok(await board.locator('.renaming').evaluate((el) => el.scrollWidth <= el.clientWidth));
      if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) {
        await dock.screenshot({
          path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, 'rename-' + width + '-' + colorScheme + '.png'),
        });
      }
      await board.getByRole('textbox', { name: 'Chat name' }).fill('Morning Desk');
      await board.getByRole('button', { name: 'SAVE', exact: true }).click();
      await expect(board.locator('#supplier .target')).toHaveCSS('font-size', '14px');
      await expect(feed).not.toContainText('CHECK DELIVERY IN ECO');
      await expect(board.getByRole('button', { name: 'SHOW HIDDEN' })).toHaveCount(0);
    }
    await board.locator('#edit-opening').click();
    await expect(board.locator('#opening')).toBeVisible();
    await expect(board.locator('.template button')).toHaveCount(1);
    if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) await dock.screenshot({
      path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, 'template-' + width + '-' + colorScheme + '.png'),
    });
    await board.locator('#edit-opening').click();
    const composer = wa.locator('footer [contenteditable=true]');
    async function typeAfterQuote(text) {
      await expect(composer).toBeFocused();
      await expect(composer).toContainText(text.split('\n')[0]);
      if (await feed.locator('[data-selected="true"]').count()) await expect(board.locator('#send')).toBeEnabled();
      await expect(board.locator('#action-error')).toBeEmpty();
      await wa.keyboard.type('here');
      // Chromium renders empty lines as <div><br></div>. innerText counts the placeholder twice.
      const lines = await composer.evaluate(el => [...el.childNodes].map(node => node.textContent));
      assert.deepEqual(lines, [...text.split('\n'), '', 'here']);
    }
    if (width === 1440) {
      const target = board.locator('#supplier .target');
      await wa.evaluate(() => { select('Buyer Desk'); window.openDelay = 2800; });
      const search = wa.locator('#side input');
      await search.fill('Manual search');
      await target.click();
      await expect(board.getByRole('alert')).toContainText('CLEAR THE WHATSAPP SEARCH');
      await expect(search).toHaveValue('Manual search');
      await expect(wa.locator('#main header')).toHaveText('Buyer Desk');
      await search.fill('');
      await target.click();
      await expect(wa.locator('#main header')).toHaveText('Test Supplier A');
      await expect(composer).toBeFocused();
      await wa.evaluate(() => { window.openDelay = 0; });
      await wa.keyboard.type('Draft');
      await composer.press('Home');
      await target.click();
      await expect(composer).toBeFocused();
      await wa.keyboard.type(' remains');
      await expect(composer).toHaveText('Draft remains');
      await expect(wa.locator('#side input')).toHaveValue('');
      assert.equal(await wa.evaluate(() => window.sent.length), 0);
      await composer.fill('');
      await board.getByRole('button', { name: 'Manage Morning Desk' }).dragTo(board.locator('#buyer'));
      await expect(board.locator('#buyer .chat')).toContainText('Morning Desk');
      await board.getByRole('button', { name: 'Manage Morning Desk' }).press('Alt+ArrowLeft');
      await expect(board.locator('#supplier .chat')).toContainText('Morning Desk');
      await board.getByLabel('USE TEMPLATE').check();
      await row(1).locator('.pick').click();
      await row(2).locator('.pick').click();
      await expect(board.locator('#send')).toHaveText('SEND TEMP & 2 ENQS');
      await expect(board.locator('#send')).toHaveCSS('background-color', 'rgb(22, 93, 194)');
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
        /^\*AMENDED \(ETA, VLSFO QUANTITY\)\*\n.*SG \*9 DEC\* \/ VLSFO \*90 MT\*$/,
      );
      await row(4).getByRole('button', { name: 'Acknowledge amendment' }).click();
      await expect(row(4)).toHaveAttribute('data-amended', 'false');
      await row(1).locator('.pick').click();
      await row(2).locator('.pick').click();
      await row(2).locator('.arrow').click();
      await expect(wa.locator('#main header')).toHaveText('Buyer Desk');
      await typeAfterQuote(records.slice(0,2).map(i=>i.text).join('\n'));
      await composer.fill('');
      // Keep the same buyer group open, change one of the two selected vessels.
      await row(1).locator('.pick').click();
      await row(3).locator('.pick').click();
      await wa.evaluate(() => { window.richEditor = 'paste'; window.pastes = []; });
      await row(2).locator('.arrow').click();
      const secondQuote = [records[1].text, records[2].text].join('\n');
      await typeAfterQuote(secondQuote);
      assert.deepEqual(await wa.evaluate(() => window.pastes), [secondQuote + '\n\n']);
      await composer.fill('');
      await wa.evaluate(() => { window.richEditor = 'ignore'; });
      await row(3).locator('.arrow').click();
      await expect(board.getByRole('alert')).toContainText('CHECK THE WHATSAPP DRAFT');
      await expect(composer).toBeEmpty();
      assert.equal(await wa.evaluate(() => window.pastes.length), 2);
      await wa.evaluate(() => { window.richEditor = ''; });
      await row(3).locator('.pick').click();
      await row(2).locator('.pick').click();
      await row(2).locator('.arrow').click();
      await expect(wa.locator('#main header')).toHaveText('Buyer Desk');
      await typeAfterQuote(records[1].text);
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      await row(1).locator('.arrow').click();
      await expect(board.getByRole('alert')).toContainText('EXISTING WHATSAPP DRAFT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      routeName = 'Duplicate Group';
      await row(1).locator('.arrow').click();
      await expect(board.getByRole('alert')).toContainText('MORE THAN ONE CHAT');
      await wa.evaluate(() => select('Duplicate Group'));
      await row(1).locator('.arrow').click();
      await expect(board.getByRole('alert')).toContainText('MORE THAN ONE CHAT');
      await expect(wa.locator('footer [contenteditable=true]')).toBeEmpty();
      await board.getByRole('button', { name: 'ADD AS BUYER' }).click();
      await row(3).dragTo(board.locator('#buyer .chat'));
      await expect(board.getByRole('alert')).toContainText('MORE THAN ONE CHAT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      records[0] = { ...records[0], revision: 2, key: 'b'.repeat(32), status: 'cancelled' };
      token = 'c'.repeat(32);
      await expect(row(1)).toContainText('CANCELLED');
      await expect(row(1).locator('.pick')).toBeDisabled();
      assert.ok(reads.delta > 0 && reads.details > 0);
      const supplier = board.locator('#supplier .chat');
      await wa.evaluate(() => select('Test Supplier A'));
      const prepared = 'Good day, please quote for the following enquiries.\n\n' + records[2].text;
      await composer.fill(prepared + ' PERSONAL NOTE');
      const personalDraft = await composer.innerText();
      await row(3).dragTo(supplier);
      await expect(board.getByRole('alert')).toContainText('EXISTING WHATSAPP DRAFT');
      assert.equal(await composer.innerText(), personalDraft);
      await composer.fill(prepared);
      await wa.locator('footer').evaluate((footer) => {
        const quote = document.createElement('button');
        quote.setAttribute('aria-label', 'Cancel reply');
        footer.append(quote);
      });
      await row(3).dragTo(supplier);
      await expect(board.getByRole('alert')).toContainText('EXISTING WHATSAPP DRAFT');
      assert.equal(await wa.evaluate(() => window.sent.length), 2);
      await wa.locator('[aria-label="Cancel reply"]').evaluate((button) => button.remove());
      const stagedDraft = await composer.innerText();
      await wa.locator('footer [title="Send"]').evaluate((button) => {
        button.hidden = true;
      });
      await row(3).dragTo(supplier);
      await expect(board.getByRole('alert')).toContainText('SEND BUTTON UNAVAILABLE');
      assert.equal(await composer.innerText(), stagedDraft);
      assert.equal(await wa.evaluate(() => Boolean(window.scheduled)), false);
      await wa.locator('footer [title="Send"]').evaluate((button) => {
        button.hidden = false;
      });
      await row(3).dragTo(supplier);
      await expect.poll(() => wa.evaluate(() => window.sent.length)).toBe(3);
      await expect(board.locator('#send')).toBeDisabled();
      await row(3).locator('.pick').click();
      await board.locator('#send').click();
      await expect(board.getByRole('alert')).toContainText('CHECK WHATSAPP FOR THE PREVIOUS SEND');
      const count = await wa.evaluate(() => window.sent.length);
      // The original SPC deliberate-repeat interval is 2.5 seconds.
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await board.locator('#send').click();
      await expect.poll(() => wa.evaluate(() => window.sent.length)).toBe(count + 1);
      await expect(board.locator('#send')).toHaveText('SEND');
      assert.equal(await wa.evaluate(() => window.sent.length), count + 1);
      // Re-render the previously verified bubble while withholding the receipt for an identical new send.
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await wa.evaluate(() => {
        window.withholdReceipt = true;
      });
      await row(3).dragTo(supplier);
      await expect(board.getByRole('alert')).toContainText('CHECK WHATSAPP FOR DELIVERY');
      await row(3).dragTo(supplier);
      await expect(board.getByRole('alert')).toContainText('CHECK WHATSAPP FOR THE PREVIOUS SEND');
      assert.equal(await wa.evaluate(() => window.sent.length), count + 2);
      // Hold the first check open so all of these drops land during the same send.
      await wa.evaluate(() => {
        window.withholdReceipt = false;
        select('Test Supplier B');
      });
      await board.getByRole('button', { name: 'ADD AS SUPPLIER' }).click();
      await wa.evaluate(() => {
        select('Buyer Desk');
        document.querySelector('footer [contenteditable]').innerText = '';
      });
      await board.getByRole('button', { name: 'ADD AS BUYER' }).click();
      const shortcut = name => board.locator('.chat').filter({ hasText: name });
      const targets = ['Morning Desk', 'Test Supplier B', 'Buyer Desk'];
      const start = await wa.evaluate(() => window.sent.length);
      const gate = Promise.withResolvers();
      delayDetails = gate.promise;
      for (const name of targets) await row(2).dragTo(shortcut(name));
      await expect(board.locator('.chat[aria-busy="true"]')).toHaveCount(3);
      // Keep the next drag over the exact shortcut past WhatsApp's first search result.
      // The native click must not steal this drop, or send the duplicate a second time.
      const from = await row(2).boundingBox();
      const to = await shortcut('Test Supplier B').boundingBox();
      await wa.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await wa.mouse.down();
      await wa.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
      const destination = board.locator('.chat[data-drop="send"]');
      await expect(destination).toContainText('Test Supplier B');
      gate.resolve();
      delayDetails = undefined;
      await expect(wa.locator('#side input')).toHaveValue('Test Supplier A');
      await wa.waitForTimeout(950);
      await expect(destination).toContainText('Test Supplier B');
      await expect(wa.locator('#main header')).toHaveText('Buyer Desk');
      await wa.mouse.up();
      await expect(destination).toHaveCount(0);
      const text = 'Good day, please quote for the following enquiries.\n\n' + records[1].text;
      await expect.poll(() => wa.evaluate(n => window.sent.slice(n).map(({ name, text }) => ({ name, text: text.replace(/\n{2,}/g, '\n\n') })), start), { timeout: 15000 })
        .toEqual(['Test Supplier A', 'Test Supplier B', 'Buyer Desk'].map(name => ({ name, text })));
      await expect(board.locator('.chat[aria-busy="true"]')).toHaveCount(0);
      assert.equal(await wa.evaluate(() => window.sent.length), start + 3);
      // A revision that changes while waiting cannot be forwarded with stale or new text.
      const hold = Promise.withResolvers();
      delayDetails = hold.promise;
      await row(4).dragTo(shortcut('Morning Desk'));
      await row(2).dragTo(shortcut('Buyer Desk'));
      records[1] = { ...records[1], key: 'f'.repeat(32), revision: 2 };
      token = 'f'.repeat(32);
      hold.resolve();
      delayDetails = undefined;
      await expect(board.getByRole('alert')).toContainText('Buyer Desk · ENQUIRY CHANGED', { timeout: 10000 });
      await expect(board.locator('.chat[aria-busy="true"]')).toHaveCount(0);
      assert.equal(await wa.evaluate(() => window.sent.length), start + 4);
    }
    await row(3).getByRole('button', { name: 'Remove from board' }).click();
    await expect(row(3)).toHaveCount(0);
    // Both traders get the same feed token. Each × belongs only to its account.
    account = other;
    await expect(row(3)).toBeVisible();
    await row(2).getByRole('button', { name: 'Remove from board' }).click();
    await expect(row(2)).toHaveCount(0);
    account = actor;
    await expect(row(2)).toBeVisible();
    await expect(row(3)).toHaveCount(0);
    records[2] = { ...records[2], key: 'e'.repeat(32), revision: 3, status: 'lost' };
    token = 'e'.repeat(32);
    await wa.reload();
    await expect(row(1)).toBeVisible();
    await expect(row(3)).toHaveCount(0);
    const batchId = '50000000-0000-4000-8000-000000000007';
    const members = ['a','b','c'].map((suffix,index) => record(suffix, 'SAMPLE ' + suffix.toUpperCase(), {
      batchId, batchPosition: index + 1, createdAt: new Date(Date.now()+1000).toISOString(),
    }));
    records.push(...members);
    token = 'c'.repeat(32);
    const batchRow = feed.locator('[data-batch]');
    await expect(batchRow).toHaveCount(1);
    await expect(batchRow).toContainText('SAMPLE · SG · 3 ENQUIRIES');
    await expect(batchRow.locator('.duplicate, .batch-detail')).toHaveCount(0);
    await expect(batchRow.locator('.arrow')).toBeEnabled();
    await expect(batchRow.locator('.remove')).toBeVisible();
    await expect(row(10)).toHaveCount(0);
    await expect.poll(() => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null))
      .filter(key=>key.startsWith('notified:new:') && /00000000000[abc]:$/.test(key)).length)).toBe(1);
    const toggle = batchRow.locator('.batch-toggle');
    await expect(toggle).toHaveAccessibleName('Expand batch');
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await toggle.click();
    await expect(toggle).toHaveAccessibleName('Collapse batch');
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(row(10).locator('.duplicate')).toBeVisible();
    await row(10).locator('.pick').click();
    await expect(batchRow.locator('.pick')).toHaveAttribute('aria-pressed','mixed');
    if (width === 1440) {
      routeName = 'Buyer Desk';
      await wa.evaluate(() => { select('Buyer Desk'); document.querySelector('footer [contenteditable]').innerText = ''; });
      await row(12).locator('.pick').click();
      await batchRow.locator('.arrow').click();
      await typeAfterQuote([members[0].text,members[2].text].join('\n'));
      await composer.fill('');
      await row(12).locator('.pick').click();
    }
    await row(10).locator('.pick').click();
    await toggle.click();
    await expect(toggle).toHaveAccessibleName('Expand batch');
    await row(2).locator('.pick').click();
    await batchRow.locator('.pick').click();
    await expect(board.locator('#send')).toContainText('4 ENQS');
    assert.ok(await batchRow.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if (process.env.ECO_SPEED_BOARD_UI_OUTPUT) await dock.screenshot({
      path: join(process.env.ECO_SPEED_BOARD_UI_OUTPUT, 'batch-' + width + '-' + colorScheme + '.png'),
    });
    if (width === 1440) {
      const count = await wa.evaluate(()=>window.sent.length);
      routeName = 'Buyer Desk';
      await wa.evaluate(() => { select('Buyer Desk'); document.querySelector('footer [contenteditable]').innerText = ''; });
      await batchRow.locator('.arrow').click();
      await typeAfterQuote(members.map(i => i.text).join('\n'));
      await expect(board.locator('#send')).toContainText('4 ENQS');
      assert.equal(await wa.evaluate(() => window.sent.length), count);
      await batchRow.dragTo(board.locator('.chat').filter({hasText:'Morning Desk'}));
      await expect.poll(()=>wa.evaluate(()=>window.sent.length),{timeout:12000}).toBe(count+1);
      const sent = await wa.evaluate(()=>window.sent.at(-1));
      assert.equal(sent.name,'Test Supplier A');
      assert.deepEqual(sent.text.split(/\n{2,}/), ['Good day, please quote for the following enquiries.',
        ...[...members,records[1]].map(i=>i.text)]);
      await expect(board.locator('.chat[aria-busy="true"]')).toHaveCount(0);
      assert.equal(await wa.evaluate(()=>window.sent.length), count+1);
    }
    records[9] = { ...members[0], key:'d'.repeat(32), event:'amend', eventRevision:2, revision:2,
      previousText:members[0].text.replace('9 DEC','8 DEC') };
    token='d'.repeat(32);
    await expect(row(10).locator('.change-heading')).toContainText('AMENDED');
    await expect(batchRow.locator('.pick')).toBeDisabled();
    await expect(row(11)).toHaveCount(0);
    const clearInactive = board.getByRole('button', { name: 'CLEAR INACTIVE' });
    await clearInactive.click();
    await expect(feed.locator('[data-closed="true"]')).toHaveCount(0);
    await expect(clearInactive).toBeDisabled();
    await expect(row(2)).toBeVisible();
    await expect(batchRow).toBeVisible();
    await batchRow.getByRole('button', { name: 'Remove batch from board' }).click();
    await expect(batchRow).toHaveCount(0);
    await wa.reload();
    await expect(row(2)).toBeVisible();
    await expect(feed.locator('[data-closed="true"], [data-batch]')).toHaveCount(0);
    for (const index of [10, 11, 12]) await expect(row(index)).toHaveCount(0);
    const beforeLarge = reads.details;
    const extra = Array.from({ length: 251 }, (_, i) => record(1, 'LARGE ' + i, {
      id: '60000000-0000-4000-8000-' + String(i).padStart(12, '0'),
      key: i.toString(16).padStart(32, '0'),
    }));
    records.push(...extra);
    token = '8'.repeat(32);
    await expect(row(records.length)).toHaveCount(1, { timeout: 12000 });
    assert.ok(reads.details >= beforeLarge + 6);
    await expect(row(2)).toBeVisible();
    await expect(row(3)).toHaveCount(0);
    records.splice(-extra.length);
    token = '9'.repeat(32);
    await expect(feed.locator('[data-id^="60000000-"]')).toHaveCount(0);
    minimum = '2.0.0';
    await expect(board.locator('#connection')).toHaveAttribute('data-warning', 'update');
    await board.getByRole('button', { name: 'Collapse board' }).click();
    await expect(wa.getByRole('button', { name: 'Open ECO SPC Speed Board' })).toHaveText('!');
    minimum = '1.1.0';
    await wa.getByRole('button', { name: 'Open ECO SPC Speed Board' }).click();
    await expect(feed).toBeVisible();
    await eco.evaluate(() => (document.documentElement.dataset.ecoDataMode = 'test'));
    assert.deepEqual(await detectVersion(), []);
    await expect(sync).toHaveAttribute('title', 'OPEN THE LIVE ECO WORKSPACE');
    await expect(board.locator('#state')).toHaveText('OFFLINE');
    await expect(feed).toBeHidden();
    role = 403;
    await eco.evaluate(() => (document.documentElement.dataset.ecoDataMode = 'live'));
    await expect(board.locator('#connection')).toContainText('ACCESS REQUIRED');
    role = 200;
    account = other;
    await expect(feed).toBeVisible();
    await expect(board.locator('#supplier .chat')).toHaveCount(0);
    await expect(row(3)).toBeVisible();
    await expect(row(5)).toBeVisible();
    await expect(batchRow).toBeVisible();
    await expect(feed.locator('[data-closed="true"]')).toHaveCount(records.filter(i => i.status !== 'open').length);
    await expect(row(2)).toHaveCount(0);
    assert.equal(await wa.evaluate(() => Boolean(window.scheduled)), false);
    account = actor;
    await wa.reload();
    await expect(board.locator('#supplier .target')).toHaveText(
      width === 1440 ? ['Morning Desk', 'Test Supplier B'] : ['Morning Desk'],
    );
    console.log('PASS', width, colorScheme, reads);
  } finally {
    await browser.close();
    await rm(local, { recursive: true, force: true });
  }
}
