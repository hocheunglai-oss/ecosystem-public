import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { PLATFORM_BRIEF_PATH } from '../shared/platformBrief.ts';
import { platformBriefSignInHtml, platformBriefSignInPolicy, platformBriefSignInScript } from '../server/platformBrief/signin.ts';

const admin = { isActive: true, activated: true, isAdmin: true };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(initial = () => Promise.resolve(new Response(null, { status: 401 }))) {
  const windowEvents: Record<string, () => void> = {}, documentEvents: Record<string, () => void> = {};
  const state = { calls: 0, status: { textContent: '' }, redirects: [] as string[], hidden: false, response: initial };
  const document = { getElementById: (id: string) => id === 'signin-status' ? state.status : null,
    get hidden() { return state.hidden; }, addEventListener: (event: string, listener: () => void) => { documentEvents[event] = listener; } };
  runInNewContext(platformBriefSignInScript, {
    document, AbortSignal,
    window: { location: { replace: (path: string) => { state.redirects.push(path); } },
      addEventListener: (event: string, listener: () => void) => { windowEvents[event] = listener; } },
    fetch: async (path: string, options: RequestInit) => {
      assert.equal(path, '/api/access/session'); assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store'); assert.ok(options.signal); state.calls++;
      return state.response();
    },
  });
  await turn();
  return { state, focus: () => windowEvents.focus(), visibility: () => documentEvents.visibilitychange() };
}

test('generic shell has only fixed sign-in/document links and a hash-authorized inline style', () => {
  assert.match(platformBriefSignInHtml, /<h1>Sign in to ECO to open this document<\/h1>/);
  assert.match(platformBriefSignInHtml, /href="\/" target="_blank" rel="noopener">SIGN IN/);
  assert.ok(platformBriefSignInHtml.includes('href="' + PLATFORM_BRIEF_PATH + '">OPEN DOCUMENT'));
  assert.ok(platformBriefSignInHtml.includes('src="' + PLATFORM_BRIEF_PATH + '?signin=1"'));
  assert.match(platformBriefSignInHtml, /role="status" aria-live="polite"/);
  assert.doesNotMatch(platformBriefSignInHtml, /<form|<input|<img|assets\/|returnTo|\son[a-z]+\s*=/);
  const style = platformBriefSignInHtml.match(/<style>([^]*?)<\/style>/)?.[1]; assert.ok(style);
  assert.ok(platformBriefSignInPolicy.includes("style-src 'sha256-" + createHash('sha256').update(style).digest('base64') + "'"));
  assert.match(platformBriefSignInPolicy, /connect-src 'self'/);
  assert.doesNotMatch(platformBriefSignInPolicy, /unsafe-inline/);
  assert.doesNotMatch(platformBriefSignInScript, /setInterval|setTimeout\s*\(|localStorage|location\.search|returnTo|password|token/i);
});

test('signed-out visitors are checked once, then only on focus or becoming visible', async () => {
  const f = await fixture(); assert.equal(f.state.calls, 1); assert.deepEqual(f.state.redirects, []);
  assert.match(f.state.status.textContent, /Sign in to ECO/);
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
    assert.deepEqual(f.state.redirects, []); assert.equal(f.state.status.textContent, 'Access could not be checked. Please try again.');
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
