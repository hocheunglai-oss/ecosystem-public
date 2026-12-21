import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const extension = resolve('tools/eco-imo');
const profile = await mkdtemp(join(tmpdir(), 'eco-imo-'));
const browser = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  // A new extension-created tab may start loading before Playwright can route it.
  // Substitute a blank tab at creation so tests never contact Google.
  await worker.evaluate(() => {
    const create=chrome.tabs.create.bind(chrome.tabs);
    globalThis.searchUrls=[];
    chrome.tabs.create=options=>{
      globalThis.searchUrls.push(options.url);
      return create({...options,url:'about:blank'});
    };
  });
  await browser.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'eco.fcuno.com') return route.abort();
    return route.fulfill({contentType:'text/html',body:`<html data-eco-data-mode="live"><body>
      <button>Check IMO</button><output></output>
      <script>
        const ticket = crypto.randomUUID();
        document.querySelector('button').onclick = () => {
          const url = 'https://www.google.com/search?q=SHIP%20' + location.search.slice(1) + '%20vessel%20IMO';
          document.dispatchEvent(new CustomEvent('eco-imo-open', { cancelable:true,detail:JSON.stringify({ ticket, url }) }));
        };
        document.addEventListener('eco-imo-result', event => {
          const result = JSON.parse(event.detail);
          if (result.ticket !== ticket) return;
          document.querySelector('output').textContent = result.text;
          event.preventDefault();
        });
      </script></body></html>`});
  });
  async function check(name) {
    const eco = await browser.newPage();
    await eco.goto('https://eco.fcuno.com/?'+name);
    const before = await worker.evaluate(async () => Object.keys(await chrome.storage.session.get()));
    await Promise.all([browser.waitForEvent('page',{timeout:5000}),eco.getByRole('button').click()]);
    await expect.poll(()=>worker.evaluate(async () => Object.keys(await chrome.storage.session.get()).length)).toBe(before.length+1);
    const record = await worker.evaluate(async prior =>
      Object.entries(await chrome.storage.session.get()).find(([key])=>!prior.includes(key)),before);
    assert.equal(await worker.evaluate(()=>globalThis.searchUrls.at(-1)),'https://www.google.com/search?q=SHIP%20'+name+'%20vessel%20IMO');
    assert.deepEqual(Object.keys(record[1]).sort(),['documentId','expires','tab','ticket']);
    return {eco,id:Number(record[0].split(':')[1])};
  }
  // Chromium does not expose its native menu to Playwright. Invoke the registered handler's implementation.
  const choose = (id,selectionText,pageUrl='https://www.google.com/search?q=test') =>
    worker.evaluate(args => returnSelection({ ...args, menuItemId:'send-to-ecosystem' },{id:args.id}),{id,selectionText,pageUrl});
  const first = await check('ONE'), second = await check('TWO');
  assert.deepEqual(await worker.evaluate(()=>chrome.runtime.getManifest().permissions),['contextMenus','storage']);
  await choose(second.id,'Untrusted','https://example.test/search');
  await expect(second.eco.locator('output')).toBeEmpty();
  await choose(second.id,'SHIP TWO');
  await expect(second.eco.locator('output')).toHaveText('SHIP TWO');
  await expect(first.eco.locator('output')).toBeEmpty();
  await choose(first.id,'SHIP ONE');
  await choose(first.id,'Duplicate');
  await expect(first.eco.locator('output')).toHaveText('SHIP ONE');
  const stale = await check('OLD');
  await stale.eco.reload();
  await choose(stale.id,'Stale').catch(error=>assert.match(error.message,/Receiving end|connection|document|closed/i));
  await expect(stale.eco.locator('output')).toBeEmpty();
  assert.deepEqual(await worker.evaluate(()=>chrome.storage.session.get()),{});
  console.log('PASS two simultaneous ECO searches, out-of-order selection, source, replay and stale document');
} finally {
  await browser.close();
  await rm(profile,{recursive:true,force:true});
}
