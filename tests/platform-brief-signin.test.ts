import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { PLATFORM_BRIEF_PATH } from '../shared/platformBrief.ts';
import { platformBriefSignInHtml, platformBriefSignInPolicy, platformBriefSignInScript } from '../server/platformBrief/signin.ts';

const admin = { isActive: true, activated: true, isAdmin: true };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(initial = () => Promise.resolve(new Response(null, { status: 401 })), preference: string | null = null, blocked = false) {
  const windowEvents: Record<string, () => void> = {}, documentEvents: Record<string, () => void> = {};
  const state = { calls: 0, status: { textContent: '' }, redirects: [] as string[], hidden: false, response: initial,
    preference, blocked, root: { dataset: { theme: '' } } };
  const document = { getElementById: (id: string) => id === 'signin-status' ? state.status : null,
    documentElement: state.root,
    get hidden() { return state.hidden; }, addEventListener: (event: string, listener: () => void) => { documentEvents[event] = listener; } };
  runInNewContext(platformBriefSignInScript, {
    document, AbortSignal,
    window: { location: { replace: (path: string) => { state.redirects.push(path); } },
      localStorage: { getItem: (key: string) => { assert.equal(key, 'ecosystem.theme.v1'); if (state.blocked) throw Error('Storage unavailable'); return state.preference; } },
      addEventListener: (event: string, listener: () => void) => { windowEvents[event] = listener; } },
    fetch: async (path: string, options: RequestInit) => {
      assert.equal(path, '/api/access/session'); assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store'); assert.ok(options.signal); state.calls++;
      return state.response();
    },
  });
  await turn();
  return { state, focus: () => windowEvents.focus(), visibility: () => documentEvents.visibilitychange(), storage: () => windowEvents.storage() };
}

test('generic shell has only fixed sign-in/document links and a hash-authorized inline style', () => {
  assert.match(platformBriefSignInHtml, /<h1>SIGN IN TO ECO TO OPEN THIS DOCUMENT<\/h1>/);
  assert.match(platformBriefSignInHtml, /<main id="root"><section class="workspace-module brief-signin">/);
  assert.match(platformBriefSignInHtml, /class="ui-button ui-button--primary"/);
  assert.match(platformBriefSignInHtml, /class="ui-button ui-button--secondary"/);
  assert.match(platformBriefSignInHtml, /href="\/" target="_blank" rel="noopener">SIGN IN/);
  assert.ok(platformBriefSignInHtml.includes('href="' + PLATFORM_BRIEF_PATH + '">OPEN DOCUMENT'));
  assert.ok(platformBriefSignInHtml.includes('src="' + PLATFORM_BRIEF_PATH + '?signin=1"'));
  assert.match(platformBriefSignInHtml, /role="status" aria-live="polite"/);
  assert.doesNotMatch(platformBriefSignInHtml, /<form|<input|<img|assets\/|returnTo|\son[a-z]+\s*=/);
  const style = platformBriefSignInHtml.match(/<style>([^]*?)<\/style>/)?.[1]; assert.ok(style);
  assert.ok(platformBriefSignInPolicy.includes("style-src 'sha256-" + createHash('sha256').update(style).digest('base64') + "'"));
  assert.match(platformBriefSignInPolicy, /connect-src 'self'/);
  assert.doesNotMatch(platformBriefSignInPolicy, /unsafe-inline/);
  assert.doesNotMatch(platformBriefSignInScript, /setInterval|setTimeout\s*\(|location\.search|returnTo|password|token|matchMedia|\.setItem\(|\.removeItem\(/i);
});

test('shell embeds exact canonical CSS and Vercel explicitly bundles its single source file', () => {
  const canonical = readFileSync(join(process.cwd(), 'src/design-system.css'), 'utf8');
  const style = platformBriefSignInHtml.match(/<style>([^]*?)<\/style>/)?.[1]; assert.ok(style);
  assert.ok(style.startsWith(canonical + '\n'));
  const adapter = style.slice(canonical.length);
  assert.doesNotMatch(adapter, /#[0-9a-f]{3,8}\b|\brgba?\(|(?:background|color):(?:Canvas|CanvasText|GrayText|LinkText)\b|border-radius|font-size|:focus-visible/i);
  assert.match(adapter, /background:var\(--ui-canvas\)/);
  const vercel = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8'));
  assert.equal(vercel.functions['api/admin/platform-brief.ts'].includeFiles, 'src/design-system.css');
});

test('all visible shell labels and status strings are uppercase while link destinations retain their case', () => {
  const content = platformBriefSignInHtml.replace(/<style>[^]*?<\/style>/g, '').replace(/<script[^>]*>[^]*?<\/script>/g, '');
  const labels = [...content.matchAll(/>([^<>]+)</g)].map(match => match[1].trim()).filter(Boolean);
  assert.ok(labels.length >= 4);
  for (const text of labels) assert.equal(text, text.toUpperCase());
  for (const match of platformBriefSignInScript.matchAll(/say\('([^']+)'\)/g)) assert.equal(match[1], match[1].toUpperCase());
  assert.ok(platformBriefSignInHtml.includes('href="' + PLATFORM_BRIEF_PATH + '"'));
});

test('missing canonical CSS fails closed instead of introducing independent fallback styling', () => {
  const module = new URL('../server/platformBrief/signin.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', 'await import(' + JSON.stringify(module) + ')'], { cwd: tmpdir(), encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ENOENT/);
  assert.match(result.stderr, /design-system\.css/);
});

test('saved ECO theme is exact dark-or-light, never the operating-system preference', async () => {
  for (const [saved, theme] of [['dark', 'dark'], ['light', 'light'], ['DARK', 'light'], ['unexpected', 'light'], [null, 'light']] as const) {
    const f = await fixture(undefined, saved);
    assert.equal(f.state.root.dataset.theme, theme);
  }
  const blocked = await fixture(undefined, 'dark', true);
  assert.equal(blocked.state.root.dataset.theme, 'light');
});

test('cross-tab storage, focus and visible events track ECO theme without writing storage or polling', async () => {
  const f = await fixture(undefined, 'dark'); assert.equal(f.state.root.dataset.theme, 'dark');
  f.state.preference = 'light'; f.storage(); assert.equal(f.state.root.dataset.theme, 'light');
  assert.equal(f.state.calls, 1, 'Storage-only changes do not request another session.');
  f.state.preference = 'dark'; f.focus(); await turn(); assert.equal(f.state.root.dataset.theme, 'dark');
  f.state.preference = 'light'; f.state.hidden = true; f.visibility(); await turn(); assert.equal(f.state.root.dataset.theme, 'dark');
  f.state.hidden = false; f.visibility(); await turn(); assert.equal(f.state.root.dataset.theme, 'light');
  f.state.blocked = true; f.focus(); await turn(); assert.equal(f.state.root.dataset.theme, 'light');
});

test('signed-out visitors are checked once, then only on focus or becoming visible', async () => {
  const f = await fixture(); assert.equal(f.state.calls, 1); assert.deepEqual(f.state.redirects, []);
  assert.match(f.state.status.textContent, /SIGN IN TO ECO/);
  await turn(); assert.equal(f.state.calls, 1);
  f.state.hidden = true; f.visibility(); await turn(); assert.equal(f.state.calls, 1);
  f.state.hidden = false; f.visibility(); await turn(); assert.equal(f.state.calls, 2);
  f.focus(); await turn(); assert.equal(f.state.calls, 3);
});

test('a real active activated administrator outside preview reloads only the fixed document', async () => {
  const f = await fixture(() => Promise.resolve(Response.json({ user: admin, preview: null })));
  assert.deepEqual(f.state.redirects, [PLATFORM_BRIEF_PATH]);
  const missingPreview = await fixture(() => Promise.resolve(Response.json({ user: admin })));
  assert.deepEqual(missingPreview.state.redirects, []);
});

test('ordinary, inactive, unactivated and all preview sessions never open the private document', async () => {
  const sessions = [
    { user: null, preview: null }, { user: { ...admin, isActive: false }, preview: null },
    { user: { ...admin, activated: false }, preview: null }, { user: { ...admin, isAdmin: false }, preview: null },
    ...['admin', 'trader', 'spc-trader', 'manager', 'credit'].map(role => ({ user: admin, preview: { role } })),
  ];
  for (const value of sessions) {
    const f = await fixture(() => Promise.resolve(Response.json(value)));
    assert.deepEqual(f.state.redirects, []); assert.ok(f.state.status.textContent.length > 0);
  }
});

test('provider, JSON and network errors stay generic and permit later focus recovery', async () => {
  for (const response of [
    () => Promise.resolve(new Response('private provider diagnostics', { status: 503 })),
    () => Promise.resolve(new Response('private malformed data', { status: 200 })),
    () => Promise.reject(new Error('private network token')),
  ]) {
    const f = await fixture(response);
    assert.deepEqual(f.state.redirects, []); assert.equal(f.state.status.textContent, 'ACCESS COULD NOT BE CHECKED. PLEASE TRY AGAIN.');
    f.state.response = () => Promise.resolve(Response.json({ user: admin, preview: null }));
    f.focus(); await turn(); assert.deepEqual(f.state.redirects, [PLATFORM_BRIEF_PATH]);
  }
});

test('focus/visibility events cannot create concurrent session checks', async () => {
  let release: (value: Response) => void = () => {};
  const f = await fixture(() => new Promise<Response>(resolve => { release = resolve; }));
  f.focus(); f.visibility(); await turn(); assert.equal(f.state.calls, 1);
  release(new Response(null, { status: 401 })); await turn();
  f.state.response = () => Promise.resolve(new Response(null, { status: 401 }));
  f.focus(); await turn(); assert.equal(f.state.calls, 2);
});
