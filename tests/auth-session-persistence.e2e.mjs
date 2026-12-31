import { openDesktopControl } from './fixtures/desktop-controls.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';
import { activateDeveloperMode, installTestWorkspacePolicy } from './fixtures/test-workspace.mjs';
import { installSharedLocations } from './fixtures/shared-locations.mjs';
import { installSharedAttachments } from './fixtures/shared-attachments.mjs';
const base = process.env.ECO_AUTH_UI_ORIGIN || 'http://127.0.0.1:4396';
const out = resolve(process.env.ECO_AUTH_UI_OUTPUT || 'output/auth-session-ui');
const member = { id: '10000000-0000-4000-8000-000000000001', email: 'trader@example.test', displayName: 'SAMPLE TRADER', officeId: 'HONG KONG', officeName: 'HONG KONG', isAdmin: true, isSpcTrader: false, isManager: false, isActive: true, activated: true, passwordChangeSuggested: false, revision: 1, capabilities: { testWorkspace: true } };
await mkdir(out, { recursive: true }); const results = [];
for (const [engine, kind] of [['chromium', chromium], ['webkit', webkit]]) {
  if (process.env.ECO_TEST_ENGINE && process.env.ECO_TEST_ENGINE !== engine) continue;
  const browser = await kind.launch({ headless: true });
  try { for (const width of [1440, 320, 390]) for (const theme of ['light', 'dark']) {
    if (process.env.ECO_TEST_WIDTH && +process.env.ECO_TEST_WIDTH !== width || process.env.ECO_TEST_THEME && process.env.ECO_TEST_THEME !== theme) continue;
    const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width < 760, hasTouch: width < 760, reducedMotion: 'reduce', colorScheme: theme });
    await installStagingCookies(context, base);
    await context.addInitScript(value => {
      if (location.protocol === 'http:' || location.protocol === 'https:') localStorage.setItem('ecosystem.theme.v1', value);
    }, theme);
    const errors = [], unexpected = [], mutations = [];
    let mode = 'unavailable', requests = 0, held = null, sessionRevision = 0;
    let passwordChangeSuggested = false;
    const session = () => ({ user: { ...member, passwordChangeSuggested, revision: ++sessionRevision, displayName: `${member.displayName} SESSION ${sessionRevision}` } });
    await context.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (path === '/api/access/session') {
        requests++;
        if (mode === 'hold') { held = route; return; }
        if (mode === 'network') return route.abort('failed');
        const valid = mode === 'valid';
        const reply = mode === 'revoked' ? { status: 401, json: { user: null } } : mode === 'unavailable' ? { status: 503, json: { message: 'Session check unavailable.' } } : { json: session() };
        // Model real network latency so the test cannot mistake a requested
        // recovery for an accepted session and race the next failure scenario.
        if (valid) await new Promise(resolve => setTimeout(resolve, 300));
        return route.fulfill(reply);
      }
      if (path === '/api/access/password') { mutations.push(path); return route.fulfill({ json: session() }); }
      if (path === '/api/access/password-prompt') { mutations.push(path); passwordChangeSuggested = false; return route.fulfill({ json: session() }); }
      if (path === '/api/access/logout') { mutations.push(path); mode = 'revoked'; return route.fulfill({ json: { user: null } }); }
      if (path === '/api/access/login' || path === '/api/access/activate') { mutations.push(path); mode = 'valid'; return route.fulfill({ json: session() }); }
      if (path === '/api/profile-tabs/list') { const query = new URL(request.url()).searchParams; return route.fulfill({ json: { target: { kind: query.get('kind'), id: query.get('id') }, shared: { revision: 0, tabs: [] }, private: { revision: 0, tabs: [] } } }); }
      if (path === '/api/intelligence/snapshot') return route.fulfill({ json: { available: false, snapshot: null } });
      if (path === '/api/enquiries/dispatcher') return route.fulfill({ json: { routes: [] } });
      if (path === '/api/enquiries/inbox') return route.fulfill({ json: { items: [], unreadCount: 0, nextCursor: null } });
      if (path === '/api/access/phone-requests') return route.fulfill({ json: { requests: [] } });
      if (path.startsWith('/api/admin/')) return route.fulfill({ json: { items: [], count: 0, nextCursor: null, periodStart: '2026-10-15T00:00:00Z', periodEnd: '2026-10-22T00:00:00Z', timeZone: 'Asia/Hong_Kong', source: 'shared-feedback' } });
      unexpected.push(path); return route.fulfill({ status: 503, json: { message: 'Unmatched fixture request.' } });
    });
    await installTestWorkspacePolicy(context);
    const locationsFixture = await installSharedLocations(context, { user: () => mode === 'revoked' ? null : member });
    const attachmentsFixture = await installSharedAttachments(context, { user: () => mode === 'revoked' ? null : member });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const isSession = request => new URL(request.url()).pathname === '/api/access/session';
    async function committedSession(action) {
      const pending = page.waitForResponse(response => isSession(response.request()) && response.status() === 200);
      await action();
      const response = await pending;
      assert.equal(await response.finished(), null, 'recovery response finished successfully');
      const accepted = await response.json();
      // This value changes only in a fresh authenticated response. Seeing it in
      // the account header proves React consumed that exact response; an unchanged
      // form value or request count cannot establish completed recovery.
      await expect(page.locator('.hud-identity strong')).toHaveText(accepted.user.displayName);
    }
    async function failedSession(failureMode) {
      const completed = failureMode === 'network'
        ? page.waitForEvent('requestfailed', { predicate: isSession })
        : page.waitForResponse(response => isSession(response.request()) && response.status() === 503);
      mode = failureMode; await focus();
      const result = await completed;
      if (failureMode !== 'network') assert.equal(await result.finished(), null);
    }
    const shot = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ': overflow');
      await page.screenshot({ path: resolve(out, `${engine}-${width}-${theme}-${name}.png`), animations: 'disabled', fullPage: true });
    };
    const signIn = async () => {
      await page.getByLabel('Email', { exact: true }).fill(member.email);
      await page.getByLabel('Password', { exact: true }).fill('Synthetic Password 8');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toBeVisible();
    };
    try {
      // Credentials must work while the initial session probe is unavailable.
      // Keep probes failing until the credential endpoint receives the request;
      // a focus event or automatic retry cannot accidentally recover this case.
      for (const credential of ['login', 'invite', 'recovery']) {
        mode = 'unavailable';
        // A hash-only navigation would reuse the signed-out provider instead
        // of exercising a fresh initial session probe.
        await page.goto('about:blank');
        await page.goto(base + (credential === 'login' ? '' : `/#token_hash=synthetic-token-${credential}&type=${credential}`));
        await expect(page.getByRole('alert')).toContainText('Reconnecting');
        const start = mutations.length;
        if (credential === 'login') {
          passwordChangeSuggested = true;
          await signIn();
        } else {
          await page.getByLabel('New password', { exact: true }).fill('Synthetic Password 8');
          await page.getByLabel('Confirm password', { exact: true }).fill('Synthetic Password 8');
          await page.getByRole('button', { name: 'Set password', exact: true }).click();
          await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toBeVisible();
        }
        assert.deepEqual(mutations.slice(start), [credential === 'login' ? '/api/access/login' : '/api/access/activate']);
        if (credential === 'login') {
          const prompt = page.getByLabel('Change password invitation');
          const skip = prompt.getByRole('button', { name: 'Skip', exact: true });
          await expect(skip).toHaveCSS('border-radius', '999px');
          await expect(skip).toHaveCSS('min-height', width < 760 ? '44px' : '36px');
          await expect(prompt.getByRole('button', { name: 'Change password', exact: true })).toHaveCSS('border-radius', '999px');
          const bounds = await prompt.boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
          await shot('password-prompt');
          if (width < 760) await skip.tap();
          else await skip.press('Enter');
          await expect(prompt).toHaveCount(0);
          assert.deepEqual(mutations.slice(start), ['/api/access/login', '/api/access/password-prompt']);
        }
        await expect(page.getByRole('alert')).toHaveCount(0);
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(page.getByRole('button', { name: /^(Sign in|Set password)$/ })).toBeVisible();
      }
      mutations.length = 0; mode = 'unavailable';
      // No browser-stored identity can authenticate while the service is offline.
      await page.goto(base); await expect(page.getByRole('alert')).toContainText('Reconnecting');
      await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toHaveCount(0);
      // Bounded automatic retry succeeds without entering a password.
      await committedSession(() => { mode = 'valid'; });
      await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toBeVisible();
      assert.equal(mutations.length, 0);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const draft = page.getByLabel('New password', { exact: true });
      await draft.fill('Unsaved Fixture 8');
      for (const temporary of ['unavailable', 'network']) {
        await failedSession(temporary);
        await page.getByLabel('Current password', { exact: true }).fill('Synthetic Current 8');
        await page.getByLabel('Confirm password', { exact: true }).fill('Unsaved Fixture 8');
        await page.getByRole('button', { name: 'Change password', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('SESSION TO RECONNECT');
        assert.equal(mutations.length, 0, 'unverified local writes never reach API');
        await expect(draft).toHaveValue('Unsaved Fixture 8');
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
        await committedSession(async () => { mode = 'valid'; await page.evaluate(() => window.dispatchEvent(new Event('online'))); });
        await expect(draft).toHaveValue('Unsaved Fixture 8');
      }
      await shot('recovered-draft');
      await page.getByRole('button', { name: 'Change password', exact: true }).click();
      await expect(page.locator('.password-settings [role="status"]')).toHaveText('Password changed.');
      await draft.fill('Unsaved Fixture 8');
      mode = 'hold'; held = null; const before = requests;
      await page.evaluate(() => { for (let i = 0; i < 8; i++) { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('online')); } });
      await expect.poll(() => Boolean(held)).toBe(true);
      assert.equal(requests, before + 1, 'overlapping refresh triggers share one server check');
      await committedSession(async () => { mode = 'valid'; await held.fulfill({ json: session() }); }); held = null;
      await expect(draft).toHaveValue('Unsaved Fixture 8');
      // Shared location writes also reject changes during a session outage.
      await page.getByRole('button', { name: 'Close workspace', exact: true }).click();
      await activateDeveloperMode(page);
      const navigation = page.getByRole('navigation', { name: 'Workspace navigation' });
      const group = navigation.getByRole('button', { name: 'Ports & Suppliers', exact: true });
      if (await group.getAttribute('aria-expanded') !== 'true') await group.click();
      await navigation.getByRole('button', { name: 'Countries & Ports', exact: true }).click();
      const locations = page.getByRole('dialog', { name: 'Countries & Ports', exact: true });
      await openDesktopControl(locations.getByRole('button', { name: 'Add location', exact: true }));
      const form = page.getByRole('dialog', { name: 'Add location', exact: true });
      await form.getByLabel('Name', { exact: true }).fill('SESSION FIXTURE PORT');
      await form.getByLabel('Country', { exact: true }).selectOption({ label: 'Japan' });
      const locationsBefore = locationsFixture.envelope();
      const sharedWritesBefore = locationsFixture.requests.length;
      await failedSession('unavailable');
      await form.getByRole('button', { name: 'Add location', exact: true }).click();
      await expect(form.getByRole('alert')).toContainText('SESSION TO RECONNECT');
      assert.deepEqual(locationsFixture.envelope(), locationsBefore, 'unverified session leaves shared location records unchanged');
      assert.equal(locationsFixture.requests.length, sharedWritesBefore, 'unverified session cannot dispatch a shared location write');
      await expect(form.getByLabel('Name', { exact: true })).toHaveValue('SESSION FIXTURE PORT');
      await committedSession(async () => { mode = 'valid'; await focus(); });
      await form.getByRole('button', { name: 'Add location', exact: true }).click();
      await expect(form).toHaveCount(0);
      assert.equal(locationsFixture.envelope().revision, locationsBefore.revision + 1);
      assert.equal(locationsFixture.snapshot().ports.length, locationsBefore.snapshot.ports.length + 1);
      assert.equal(locationsFixture.requests.length, sharedWritesBefore + 1, 'verified recovery publishes the draft once');
      await locations.getByRole('button', { name: 'Close workspace', exact: true }).click();
      // A definitive revocation still clears the UI and its unsaved account form.
      mode = 'revoked'; await focus();
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      await expect(draft).toHaveCount(0);
      await signIn();
      // A response started before logout cannot restore a signed-out account.
      mode = 'hold'; held = null; await focus(); await expect.poll(() => Boolean(held)).toBe(true);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      await held.fulfill({ json: session() }).catch(() => {}); held = null;
      await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toHaveCount(0);
      await signIn();
      // Cross-tab invalidation interrupts an old check and obtains fresh authority.
      mode = 'hold'; held = null; await focus(); await expect.poll(() => Boolean(held)).toBe(true);
      const stale = held; mode = 'revoked';
      await page.evaluate(() => { const channel = new BroadcastChannel('eco-access-invalidation'); channel.postMessage('refresh-needed'); channel.close(); });
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      await stale.fulfill({ json: session() }).catch(() => {});
      await expect(page.getByRole('main', { name: 'ECOSYSTEM workspace' })).toHaveCount(0);
      assert.deepEqual(unexpected, []); assert.deepEqual(errors, []);
      assert.equal(locationsFixture.requests.length, 1, 'only the explicitly recovered location draft is published');
      assert.deepEqual(attachmentsFixture.requests.filter(request => request.body), [], 'session checks never modify shared attachments');
      assert.deepEqual(mutations, ['/api/access/password', '/api/access/login', '/api/access/logout', '/api/access/login']);
      results.push({ engine, width, theme, ok: true }); console.log(`PASS ${engine} ${width} ${theme}`);
    } catch (error) { await shot('failure').catch(() => {}); throw error; }
    finally { await context.close(); }
  } } finally { await browser.close(); }
}
await writeFile(resolve(out, 'results.json'), JSON.stringify({ base, results, checked: 'Initial 503 permits credential login/invite/recovery and automatic recovery, background 503/network preserves unsaved form and blocks account/shared-location writes until verified recovery, one recovered shared-location publication, no attachment mutations, online recovery, single-flight refresh, definitive 401, logout race, cross-tab invalidation.', limits: 'Isolated browsers and synthetic API responses; cookie expiry/rotation/revocation also covered by real Supabase SDK adapter unit tests. Physical devices and native Safari were not tested.' }, null, 2));
