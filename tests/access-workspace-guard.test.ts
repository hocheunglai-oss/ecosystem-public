import test from 'node:test';
import assert from 'node:assert/strict';
import { accessRequest } from '../src/auth';
import { setWorkspaceDataMode } from '../src/lib/testWorkspaceGuard';
import { setSessionUnavailable, assertSessionAvailable, isSessionUnavailable } from '../src/lib/sessionGuard';

async function withFetch(work: (calls: { url: string; method: string }[]) => Promise<void>) {
  const original = globalThis.fetch;
  const calls: { url: string; method: string }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try { await work(calls); }
  finally { globalThis.fetch = original; setWorkspaceDataMode('live'); setSessionUnavailable(false); }
}

test('unverified session freezes local and API writes while session checks and logout remain available', async () => {
  await withFetch(async calls => {
    setSessionUnavailable(true);
    assert.equal(isSessionUnavailable(), true);
    assert.throws(assertSessionAvailable, /SESSION TO RECONNECT/);
    for (const path of ['password', 'phone-requests', 'users']) await assert.rejects(accessRequest(path, {}), /SESSION TO RECONNECT/);
    assert.deepEqual(calls, []);
    await accessRequest('session'); await accessRequest('logout', {});
    assert.equal(calls.length, 2);
    setSessionUnavailable(false);
    assert.equal(isSessionUnavailable(), false);
    await accessRequest('phone-requests', {});
    assert.equal(calls.length, 3);
  });
});

test('TEST blocks real user administration and phone changes before fetch with a definite rejection', async () => {
  await withFetch(async calls => {
    setWorkspaceDataMode('test');
    for (const [path, body] of [
      ['users/create', {}], ['users', {}], ['users/delete', {}], ['users/reset-password', {}],
      ['phone-requests', {}], ['phone-requests/review', { decision: 'approve' }],
      ['phone-requests/review', { decision: 'decline' }], ['future-business-mutation', {}],
    ] as const) {
      await assert.rejects(accessRequest(path, body), (error: unknown) => {
        assert.ok(error instanceof Error); assert.match(error.message, /Switch to LIVE/);
        assert.equal((error as Error & { status: number }).status, 403); return true;
      });
    }
    assert.deepEqual(calls, []);
  });
});

test('TEST retains identity controls and authorized read requests; returning LIVE restores normal API dispatch', async () => {
  await withFetch(async calls => {
    setWorkspaceDataMode('test');
    for (const path of ['login', 'activate', 'password', 'password-prompt', 'logout']) {
      await accessRequest(path, {});
    }
    for (const path of ['users', 'phone-requests', 'session']) await accessRequest(path);
    assert.equal(calls.length, 8); assert.equal(calls.filter(call => call.method === 'GET').length, 3);
    setWorkspaceDataMode('live');
    for (const path of ['users/create', 'users', 'users/delete', 'users/reset-password', 'phone-requests', 'phone-requests/review']) await accessRequest(path, {});
    assert.equal(calls.length, 14);
  });
});
