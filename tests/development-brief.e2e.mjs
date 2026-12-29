import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { installEmptyLiveInbox } from './fixtures/empty-live-inbox.mjs';
import { installTestWorkspacePolicy } from './fixtures/test-workspace.mjs';
import { invalidateFixtureAuthority } from './fixtures/authority-transition.mjs';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';

const base = process.env.ECO_BRIEF_UI_ORIGIN || 'http://127.0.0.1:4327';
const out = resolve(process.env.ECO_BRIEF_UI_OUTPUT || 'output/development-brief-ui');
const packetRoot = process.env.ECO_BRIEF_UI_PACKET;
const packetManifest = packetRoot ? JSON.parse(await readFile(resolve(packetRoot, 'manifest.private.json'), 'utf8')) : null;
const packetHandler = packetRoot ? await import('../server/platformBrief/handler.ts') : null;
const admin = { id: '10000000-0000-4000-8000-000000000001', email: 'brief-admin@example.test', displayName: 'BRIEF ADMIN',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isSpcTrader: false, isManager: false,
  isActive: true, activated: true, passwordChangeSuggested: false, revision: 1 };
// Only a synthetic protocol fixture: actual private HTML and server permission
// enforcement are verified separately, never copied into the public UI tests.
const documentFixture = `<!doctype html><html><head><style>
body{font:16px sans-serif;background:#fff;color:#171717;margin:24px}
:root[data-theme=dark] body{background:#1c1c1e;color:#f5f5f7}
</style></head><body><main><a href="#sample">FIRST DOCUMENT CONTROL</a><button id="sample">LAST DOCUMENT CONTROL</button></main><script>
document.documentElement.dataset.theme=localStorage.getItem('ecosystem.theme.v1')==='dark'?'dark':'light';
document.addEventListener('keydown',event=>{const controls=[...document.querySelectorAll('a,button')];
if(event.key==='Escape'){event.preventDefault();parent.postMessage({type:'eco-brief-close'},location.origin)}
if(event.key==='Tab'&&((event.shiftKey&&document.activeElement===controls[0])||(!event.shiftKey&&document.activeElement===controls.at(-1)))){
event.preventDefault();parent.postMessage({type:'eco-brief-focus',direction:event.shiftKey?'previous':'next'},location.origin)}});
parent.postMessage({type:'eco-brief-ready'},location.origin);
</script></body></html>`;
const results = [];
await mkdir(out, { recursive: true });

async function fixtures(context) {
  await installTestWorkspacePolicy(context);
  await installEmptyLiveInbox(context);
  const state = { user: { ...admin }, privateReads: [], documentReads: 0, privateStatus: 200, writes: [] };
  await context.route('**/api/access/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname.split('/api/access/')[1];
    if (request.method() !== 'GET') state.writes.push(path);
    if (path === 'session') return state.user?.isActive && state.user.activated ? route.fulfill({ json: { user: state.user } }) : route.fulfill({ status: 401, json: { message: 'SIGN IN REQUIRED.' } });
    return route.fulfill({ json: { users: [state.user], requests: [], offices: [{ id: 'HK', name: 'HONG KONG' }] } });
  });
  await context.route('**/api/admin/**', route => route.fulfill({ json: { items: [], count: 0 } }));
  await context.route('**/api/admin/platform-brief**', async route => {
    const request = route.request(), url = new URL(request.url());
    state.privateReads.push(request.url());
    assert.equal(url.pathname, '/api/admin/platform-brief', 'A published reader must not call an editing endpoint');
    assert.equal(request.method(), 'GET', 'The reader only loads immutable resources');
    if (!url.searchParams.has('asset')) state.documentReads++;
    const denyHeaders = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
    if (state.privateStatus !== 200) return route.fulfill({ status: 503, headers: denyHeaders, contentType: 'application/json', body: JSON.stringify({ message: 'Brief unavailable.' }) });
    if (!packetRoot) return route.fulfill({ contentType: 'text/html', body: documentFixture });
    const response = await packetHandler.handlePlatformBrief(new Request(request.url(), { method: request.method() }), { origin: new URL(base).origin }, {
      cookies: [], currentUser: async () => state.user,
    }, { read: async objectPath => {
      const name = objectPath.slice(packetManifest.prefix.length + 1);
      if (!Object.hasOwn(packetManifest.assets, name)) throw Error('Unpinned private asset.');
      return { bytes: await readFile(resolve(packetRoot, name)), contentType: packetManifest.assets[name].contentType };
    } }, packetManifest);
    return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  return state;
}

for (const [engine, browserType] of [['chromium', chromium], ['webkit', webkit]]) {
  if (process.env.ECO_TEST_ENGINE && process.env.ECO_TEST_ENGINE !== engine) continue;
  const browser = await browserType.launch({ headless: true, ...(engine === 'chromium' && process.env.ECO_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ECO_CHROMIUM_EXECUTABLE } : {}) });
  try { for (const width of [1440, 320, 390]) for (const theme of ['light', 'dark']) {
    if (process.env.ECO_TEST_WIDTH && +process.env.ECO_TEST_WIDTH !== width || process.env.ECO_TEST_THEME && process.env.ECO_TEST_THEME !== theme) continue;
    const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width < 760, hasTouch: width < 760, reducedMotion: 'reduce' });
    await installStagingCookies(context, base);
    const state = await fixtures(context);
    await context.addInitScript(value => { try { localStorage.setItem('ecosystem.theme.v1', value); } catch { /* A denied error iframe has no storage access. */ } }, theme);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    page.setDefaultTimeout(10000);
    const launcher = page.getByRole('button', { name: 'DEVELOPMENT BRIEF', exact: true });
    const dialog = page.getByRole('dialog', { name: 'DEVELOPMENT BRIEF', exact: true });
    const shot = async name => {
      // Chromium can briefly resize to 1×1 during full-page capture, triggering
      // the mobile breakpoint and closing the desktop reader. It fits the viewport.
      await page.screenshot({ path: `${out}/${engine}-${width}-${theme}-${name}.png`, fullPage: width < 760 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: page overflow`);
    };
    try {
      await page.goto(base);
      await expect(page.locator('.is-signed-in')).toBeVisible();
      if (width < 760) {
        await expect(launcher).toHaveCount(0);
        await expect(page.locator('.development-brief-frame')).toHaveCount(0);
        assert.equal(state.privateReads.length, 0);
        await shot('home');
        state.user = null;
        await invalidateFixtureAuthority(page, { user: null });
        await expect(page.locator('.access-login')).toBeVisible();
        await expect(launcher).toHaveCount(0);
        assert.deepEqual(state.writes, []);
        assert.deepEqual(errors, []);
        results.push({ engine, width, theme, passed: true });
        console.log(`PASS ${engine} ${width} ${theme}: mobile launcher hidden, no brief loaded, signed out`);
        continue;
      }
      await expect(launcher).toBeVisible();
      assert.equal(state.privateReads.length, 0, 'The homepage must not fetch the private document or images');
      const bounds = await launcher.boundingBox();
      assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) <= 2, 'The launcher is horizontally centered');
      assert.ok(bounds.height >= 44, 'The launcher retains a phone-sized target');
      async function checkButton() {
        await expect(launcher).toHaveCSS('color', 'rgb(255, 255, 255)');
        await expect(launcher).toHaveCSS('border-top-color', 'rgb(255, 255, 255)');
        for (const side of ['top', 'right', 'bottom', 'left']) await expect(launcher).toHaveCSS('border-' + side + '-width', '2px');
        await expect(launcher).toHaveCSS('text-align', 'center');
        await expect(launcher).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(launcher).toHaveCSS('background-image', 'none');
        await expect(launcher).toHaveCSS('text-shadow', 'none');
        await expect(launcher).toHaveCSS('box-shadow', 'none');
        await expect(launcher).toHaveCSS('text-decoration-line', 'none');
      }
      await checkButton(); await shot('home');
      await launcher.focus(); await checkButton();
      await expect(launcher).toHaveCSS('outline-color', 'rgb(255, 255, 255)');
      await expect(launcher).toHaveCSS('outline-width', '3px');
      await expect(launcher).toHaveCSS('outline-offset', '-3px');
      if (width > 760) { await launcher.hover(); await checkButton(); await page.mouse.move(0, 0); }
      await launcher.click(); await expect(dialog).toBeVisible();
      await expect(dialog.locator('iframe')).toHaveAttribute('src', '/api/admin/platform-brief?embed=1');
      const frame = page.frameLocator('iframe[title="DEVELOPMENT BRIEF"]');
      const reader = frame.locator('main');
      // WebKit can round timeOrigin differently across reads of the same document.
      // This test-only marker survives hiding the reader but never a new document.
      const instance = () => reader.evaluate(el => el.ownerDocument.ecoTestInstance ??= crypto.randomUUID());
      await expect(reader).toBeVisible();
      const firstInstance = await instance();
      if (packetRoot) {
        await expect(frame.locator('[contenteditable=true],textarea,#edit-button,#draft-controls')).toHaveCount(0);
        const choices = frame.getByRole('navigation').getByRole('button');
        await expect(choices).toHaveCount(2);
        await expect(choices.first()).toHaveAttribute('aria-current', 'true');
        const articles = frame.locator('main > article');
        await expect(articles.first()).toBeVisible();
        await expect(articles.last()).toBeHidden();
        for (const i of [0, 1]) {
          const date = i === 0 ? '2026-12-23' : '2026-12-17';
          await expect(choices.nth(i).locator('time')).toHaveAttribute('datetime', date);
          await expect(articles.nth(i).locator('header time')).toHaveAttribute('datetime', date);
        }
        const pictures = articles.first().locator('.screenshot-link');
        const sizes = [[3200, 1800], [4320, 2278]];
        await expect(pictures).toHaveCount(sizes.length);
        await expect(articles.first().locator('a[download]')).toHaveCount(sizes.length);
        await shot('latest');
        for (const [index, picture] of (await pictures.all()).entries()) {
          const [width, height] = sizes[index];
          await expect(picture.locator('img')).toHaveAttribute('width', String(width));
          await expect(picture.locator('img')).toHaveAttribute('height', String(height));
          await picture.click();
          const image = frame.locator('#image-dialog-image');
          await expect(image).toBeVisible();
          await expect.poll(() => image.evaluate(img => [img.naturalWidth, img.naturalHeight])).toEqual(sizes[index]);
          await expect(image).toHaveAttribute('src', await picture.evaluate(link => link.href));
          await shot('illustration-' + index);
          await frame.locator('#image-dialog-close').press('Escape');
          await expect(frame.locator('#image-dialog')).toBeHidden();
          await expect(picture).toBeFocused();
        }
        assert.ok(await reader.evaluate(n => n.ownerDocument.documentElement.scrollWidth <= n.ownerDocument.documentElement.clientWidth + 1));
        await choices.last().click();
        await expect(choices.last()).toHaveAttribute('aria-current', 'true');
        await expect(articles.first()).toBeHidden();
        await expect(articles.last()).toBeVisible();
        await frame.locator('.screenshot-link[href*="ports-suppliers"]').click();
        await expect.poll(() => frame.locator('#image-dialog-image').evaluate(img => img.naturalWidth)).toBe(2265);
        await shot('suppliers');
        await expect(frame.locator('#image-dialog')).toBeVisible();
        await frame.locator('#image-dialog-close').press('Escape');
        await expect(frame.locator('#image-dialog')).not.toBeVisible();
        await expect(dialog).toBeVisible();
      }
      assert.equal(state.documentReads, 1);
      if (packetRoot) {
        const images = await frame.locator('.screenshots img').evaluateAll(async images => {
          await Promise.all(images.map(async image => { image.loading = 'eager'; await image.decode(); }));
          return images.map(image => [image.naturalWidth, image.naturalHeight, image.width > 0 && image.naturalWidth === +image.getAttribute('width') && image.naturalHeight === +image.getAttribute('height')]);
        });
        assert.equal(images.length, 7);
        assert.ok(images.every(([, , valid]) => valid), 'All seven images match declared dimensions');
        await frame.getByRole('navigation').getByRole('button').first().click();
        await expect(frame.locator('main > article').first()).toBeVisible();
      }
      await dialog.getByRole('button', { name: 'Shrink window', exact: true }).click();
      await expect(dialog).toHaveAttribute('data-window-size', 'compact');
      assert.equal(await instance(), firstInstance, 'Retain the loaded reader');
      await shot('compact');
      await dialog.getByRole('button', { name: 'Expand window', exact: true }).click();
      await expect(dialog).toHaveAttribute('data-window-size', 'expanded');
      await shot('expanded');

      await page.evaluate(() => window.postMessage({ type: 'eco-brief-close' }, location.origin));
      await expect(dialog).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { origin: 'https://untrusted.example.test', source: document.querySelector('iframe').contentWindow, data: { type: 'eco-brief-close' } })));
      await expect(dialog).toBeVisible();
      const documentControls = frame.locator('a[href],button,[tabindex]').filter({ visible: true });
      await documentControls.first().press('Shift+Tab');
      await expect(dialog.getByRole('button', { name: 'Close workspace', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME', 'The host focus trap includes the reader');
      await documentControls.last().press('Tab');
      await expect(dialog.getByRole('button', { name: 'Feedback for ecosystem', exact: true })).toBeFocused();
      await documentControls.last().press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(launcher).toBeFocused();
      await launcher.click();
      assert.equal(await instance(), firstInstance, 'Retain the loaded reader');
      assert.equal(state.documentReads, 1, 'Closing and reopening retains the loaded document');
      await dialog.getByRole('button', { name: 'Close workspace', exact: true }).click();

      state.user = { ...admin, id: '10000000-0000-4000-8000-000000000002', email: 'second-brief-admin@example.test', displayName: 'SECOND BRIEF ADMIN' };
      await invalidateFixtureAuthority(page, { user: state.user });
      await expect(page.locator('.hud-identity')).toContainText('SECOND BRIEF ADMIN');
      await expect(page.locator('iframe')).toHaveCount(0);
      await launcher.click();
      await expect(reader).toBeVisible();
      assert.notEqual(await instance(), firstInstance, 'Never reuse document state across identities');
      assert.equal(state.documentReads, 2, 'A different eligible administrator receives a fresh document');
      await dialog.getByRole('button', { name: 'Close workspace', exact: true }).click();

      for (const change of [{ isAdmin: false }, { isActive: false }, { activated: false }]) {
        state.user = { ...admin };
        await invalidateFixtureAuthority(page, { user: state.user });
        await expect(launcher).toBeVisible(); await launcher.click(); await expect(dialog).toBeVisible();
        state.user = { ...admin, ...change, displayName: `BRIEF ${Object.keys(change)[0].toUpperCase()}` };
        const deniedSession = !state.user.isActive || !state.user.activated;
        await invalidateFixtureAuthority(page, { user: deniedSession ? null : state.user });
        if (deniedSession) await expect(page.locator('.access-login')).toBeVisible();
        else await expect(page.locator('.hud-identity')).toContainText(state.user.displayName);
        await expect(launcher).toHaveCount(0); await expect(page.locator('iframe')).toHaveCount(0);
      }
      state.user = { ...admin };
      await invalidateFixtureAuthority(page, { user: state.user });
      state.privateStatus = 503;
      const blockedResponse = page.waitForResponse(response => new URL(response.url()).search === '?embed=1' && response.status() === 503);
      await launcher.click();
      const blocked = await blockedResponse;
      assert.equal(blocked.headers()['x-frame-options'], 'DENY');
      assert.match(blocked.headers()['content-security-policy'], /frame-ancestors 'none'/);
      await expect(dialog).toBeVisible();
      await expect(reader).toHaveCount(0);
      await expect(frame.getByText('Brief unavailable.', { exact: true })).toHaveCount(0);
      await page.evaluate(() => {
        window.postMessage({ type: 'eco-brief-ready' }, location.origin);
        window.dispatchEvent(new MessageEvent('message', { origin: 'https://untrusted.example.test', source: document.querySelector('iframe').contentWindow, data: { type: 'eco-brief-ready' } }));
      });
      await dialog.getByRole('button', { name: 'Close workspace', exact: true }).click();
      const beforeRecovery = state.documentReads;
      state.privateStatus = 200;
      await launcher.click();
      await expect(reader).toBeVisible();
      const recoveredInstance = await instance();
      assert.equal(state.documentReads, beforeRecovery + 1, 'Reopening retries the failed instance even after forged ready messages');
      await dialog.getByRole('button', { name: 'Close workspace', exact: true }).click();
      await launcher.click();
      assert.equal(await instance(), recoveredInstance);
      assert.equal(state.documentReads, beforeRecovery + 1, 'A recovered ready reader is retained without another request');
      await page.setViewportSize({ width: 760, height: 900 });
      await expect(launcher).toHaveCount(0);
      await expect(dialog).not.toBeVisible();
      await page.setViewportSize({ width, height: 1000 });
      await expect(launcher).toBeVisible();
      await expect(dialog).not.toBeVisible();
      state.user = null;
      await invalidateFixtureAuthority(page, { user: null });
      await expect(launcher).toHaveCount(0); await expect(page.locator('iframe')).toHaveCount(0);
      await expect(page.locator('.access-login')).toBeVisible();
      assert.deepEqual(state.writes, [], 'The new workflow must not mutate business records');
      assert.deepEqual(errors, []);
      results.push({ engine, width, theme, passed: true });
      console.log(`PASS ${engine} ${width} ${theme}: on-demand read, centered launcher, resize, close/reopen, second administrator isolation, keyboard, message validation, actual access changes, failed-frame recovery, signed out`);
    } catch (error) { await shot('failure'); throw error; }
    finally { await context.close(); }
  } } finally { await browser.close(); }
}
await writeFile(`${out}/verification.json`, JSON.stringify({ base, results, privatePacket: packetManifest?.prefix ?? null,
  limits: packetRoot ? 'Actual SHA-pinned private payload and maintained handler, injected synthetic authentication. Not a live Supabase authentication test; physical devices not tested.' : 'Isolated synthetic UI fixtures. Server/private-payload integration and physical devices are separate checks.' }, null, 2));
