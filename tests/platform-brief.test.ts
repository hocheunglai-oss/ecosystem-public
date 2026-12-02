import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { AccessUser } from '../shared/access.ts';
import type { AuthConfig } from '../server/auth/config.ts';
import { ApiError } from '../server/auth/validation.ts';
import { handlePlatformBrief, type PlatformBriefGateway, type PlatformBriefStorage } from '../server/platformBrief/handler.ts';
import { platformBriefAssetNames, platformBriefAssetTypes, platformBriefMaximumBytes, platformBriefPath, type PlatformBriefManifest } from '../server/platformBrief/manifest.ts';
import { platformBriefSignInHtml, platformBriefSignInScript } from '../server/platformBrief/signin.ts';

const config: AuthConfig = { origin: 'https://eco.example.test', supabaseUrl: 'https://example.supabase.co',
  publishableKey: 'synthetic-public', secretKey: 'synthetic-secret', rateLimitSecret: 'synthetic-rate-secret-not-real-123', secureCookies: true };
const admin: AccessUser = { id: '10000000-0000-4000-8000-000000000001', email: 'admin@example.test', displayName: 'SYNTHETIC ADMIN',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true, isManager: false,
  isSpcTrader: false, passwordChangeSuggested: false, revision: 1 };
const bytes = Object.fromEntries(platformBriefAssetNames.map(name => [name, name.endsWith('.png')
  ? Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128]) : Buffer.from('Synthetic ' + name + ' only.')]));
const manifest: PlatformBriefManifest = { prefix: 'versions/synthetic-v1', assets: Object.fromEntries(platformBriefAssetNames.map(name => [name, {
  contentType: platformBriefAssetTypes[name], size: bytes[name].length, sha256: createHash('sha256').update(bytes[name]).digest('hex'),
}])) as PlatformBriefManifest['assets'] };

function fixture(user: AccessUser | null = admin) {
  const calls: string[] = [];
  const gateway: PlatformBriefGateway = { cookies: [], currentUser: async () => { calls.push('user'); return user; },
    getPreview: async () => { calls.push('preview'); return null; } };
  const storage: PlatformBriefStorage = { read: async (path, maximumBytes) => {
    calls.push('storage:' + path);
    const name = platformBriefAssetNames.find(item => path === manifest.prefix + '/' + item)!;
    assert.ok(name); assert.equal(maximumBytes, bytes[name].length);
    return { bytes: bytes[name], contentType: platformBriefAssetTypes[name] };
  } };
  const request = (query = '', method = 'GET', extra: Record<string, string> = {}) => new Request(config.origin + platformBriefPath + query, { method, headers: extra });
  return { calls, gateway, storage, request,
    run: (query = '', method = 'GET', value = manifest) => handlePlatformBrief(request(query, method), config, gateway, storage, value) };
}

test('every document and asset requires a live administrator and returns exact pinned bytes', async () => {
  for (const name of platformBriefAssetNames) {
    const f = fixture();
    const response = await f.run('?asset=' + encodeURIComponent(name));
    assert.equal(response.status, 200, name);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes[name]);
    assert.equal(response.headers.get('content-type')?.split(';')[0], platformBriefAssetTypes[name]);
    assert.equal(response.headers.get('content-length'), String(bytes[name].length));
    assert.deepEqual(f.calls, ['user', 'preview', 'storage:' + manifest.prefix + '/' + name]);
  }
});

test('additional current-interface PNGs are allowed only when explicitly pinned in the manifest', async () => {
  const name = 'assets/supplier-profile-details.png', f = fixture();
  assert.equal((await f.run('?asset=' + encodeURIComponent(name))).status, 404);
  const value = { ...manifest, assets: { ...manifest.assets, [name]: { ...manifest.assets['assets/enquiries.png'] } } };
  f.storage.read = async (path, limit) => {
    assert.equal(path, manifest.prefix + '/' + name); assert.equal(limit, bytes['assets/enquiries.png'].length);
    return { bytes: bytes['assets/enquiries.png'], contentType: 'image/png' };
  };
  const response = await f.run('?asset=' + encodeURIComponent(name), 'GET', value);
  assert.equal(response.status, 200); assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes['assets/enquiries.png']);
  for (const unsafe of ['assets/private/file.png', 'assets/supplier.profile.png', 'assets/a--b.png', 'assets/a_b.png', 'assets/mixedCase.png', 'assets/supplier.svg']) {
    const unsafeManifest = { ...manifest, assets: { ...manifest.assets, [unsafe]: { ...manifest.assets['assets/enquiries.png'] } } };
    assert.equal((await f.run('?asset=' + encodeURIComponent(unsafe), 'GET', unsafeManifest)).status, 404);
  }
});

test('only the exact authenticated embedded document can be framed on the same origin', async () => {
  for (const method of ['GET', 'HEAD']) {
    const f = fixture(), response = await f.run('?embed=1', method);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'self'/);
    assert.match(response.headers.get('cache-control')!, /private, no-store/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'HEAD' ? Buffer.alloc(0) : bytes['index.html']);
  }
  for (const query of ['', '?asset=index.html', '?asset=brief.js', '?signin=1']) {
    const response = await fixture().run(query);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  }
  for (const query of ['?embed=0', '?embed=', '?embed=%31', '?embed=1&', '?embed=1&embed=1',
    '?embed=1&asset=index.html', '?asset=index.html&embed=1', '?EMBED=1', '?embed=1&signin=1']) {
    const f = fixture(), response = await f.run(query);
    assert.equal(response.status, 404, query);
    assert.deepEqual(f.calls, []);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
  }
});

test('embedded unauthorised, preview, provider, method and integrity failures keep framing denied', async () => {
  for (const user of [null, { ...admin, isAdmin: false }, { ...admin, isActive: false }, { ...admin, activated: false }]) {
    const f = fixture(user), response = await f.run('?embed=1');
    assert.ok([401, 403].includes(response.status));
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.ok(!f.calls.some(call => call.startsWith('storage:')));
  }
  const cases = [fixture(), fixture(), fixture(), fixture()];
  cases[0].gateway.getPreview = async () => ({ role: 'admin', officeId: 'HK', officeName: 'HONG KONG', readOnly: true });
  cases[1].gateway.currentUser = async () => { throw new Error('Synthetic provider failure'); };
  cases[2].storage.read = async () => ({ bytes: Buffer.from('Changed private document'), contentType: 'text/html' });
  for (const [index, f] of cases.entries()) {
    const response = await f.run('?embed=1', index === 3 ? 'POST' : 'GET');
    assert.equal(response.status, [403, 503, 503, 405][index]);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  }
});

test('shared-buffer storage views are copied into a valid Response without changing image bytes', async () => {
  const f = fixture(), expected = bytes['assets/enquiries.png'];
  const shared = new Uint8Array(new SharedArrayBuffer(expected.byteLength));
  shared.set(expected);
  f.storage.read = async () => ({ bytes: shared, contentType: 'image/png' });
  const response = await f.run('?asset=assets%2Fenquiries.png');
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
});

test('Supabase plaintext HTML downloads still require the pinned bytes and do not relax image MIME checks', async () => {
  const f = fixture();
  f.storage.read = async () => ({ bytes: bytes['index.html'], contentType: 'text/plain; charset=utf-8' });
  const html = await f.run();
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.deepEqual(Buffer.from(await html.arrayBuffer()), bytes['index.html']);
  f.storage.read = async () => ({ bytes: Buffer.from('Changed HTML'), contentType: 'text/plain' });
  assert.equal((await f.run()).status, 503);
  f.storage.read = async () => ({ bytes: bytes['assets/enquiries.png'], contentType: 'text/plain' });
  assert.equal((await f.run('?asset=assets%2Fenquiries.png')).status, 503);
});

test('anonymous HTML returns only the generic sign-in shell; anonymous assets never redirect or read storage', async () => {
  for (const name of platformBriefAssetNames) {
    const f = fixture(null), response = await f.run(name === 'index.html' ? '' : '?asset=' + encodeURIComponent(name));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(f.calls, ['user']);
    const body = await response.text();
    assert.doesNotMatch(body, /Synthetic.*only|synthetic-secret/);
    if (name === 'index.html') {
      assert.equal(body, platformBriefSignInHtml);
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.match(response.headers.get('content-security-policy')!, /connect-src 'self'/);
      assert.match(response.headers.get('content-security-policy')!, /style-src 'sha256-[A-Za-z0-9+/=]+'/);
      assert.doesNotMatch(response.headers.get('content-security-policy')!, /unsafe-inline/);
    }
  }
});

test('public generic sign-in JavaScript requires only its exact GET or HEAD query and no account/storage reads', async () => {
  for (const method of ['GET', 'HEAD']) {
    const f = fixture(null);
    f.gateway.currentUser = async () => { throw new Error('Must not read authentication for public script.'); };
    f.gateway.getPreview = async () => { throw new Error('Must not read preview for public script.'); };
    const response = await f.run('?signin=1', method);
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/javascript; charset=utf-8');
    assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(platformBriefSignInScript)));
    assert.equal(await response.text(), method === 'HEAD' ? '' : platformBriefSignInScript);
    assert.deepEqual(f.calls, []);
  }
  for (const query of ['?signin=0', '?signin=', '?signin=%31', '?signin=1&', '?signin=1&signin=1',
    '?signin=1&asset=index.html', '?asset=index.html&signin=1', '?signin=1&returnTo=https://foreign.example.test',
    '?returnTo=https://foreign.example.test', '?signin=1&next=/private', '?SIGNIN=1']) {
    const f = fixture(null); assert.equal((await f.run(query)).status, 404, query); assert.deepEqual(f.calls, []);
  }
  const f = fixture(null); assert.equal((await f.run('?signin=1', 'POST')).status, 405); assert.deepEqual(f.calls, []);
});

test('inactive, unactivated, trader and manager identities cannot read the brief', async () => {
  for (const change of [{ isActive: false }, { activated: false }, { isAdmin: false }, { isAdmin: false, isManager: true }, { isAdmin: false, isSpcTrader: true }]) {
    for (const asset of ['', '?asset=assets%2Fenquiries.png']) {
      const f = fixture({ ...admin, ...change }), response = await f.run(asset);
      assert.ok([401, 403].includes(response.status));
      assert.ok(!f.calls.some(call => call.startsWith('storage:')));
    }
  }
});

test('every VIEW AS role is forbidden, including administrator preview', async () => {
  for (const role of ['admin', 'trader', 'manager', 'spc-trader', 'credit'] as const) {
    const f = fixture(); f.gateway.getPreview = async () => ({ role, officeId: 'HK', officeName: 'HONG KONG', readOnly: true });
    for (const name of platformBriefAssetNames) {
      assert.equal((await f.run('?asset=' + encodeURIComponent(name))).status, 403);
    }
    assert.ok(!f.calls.some(call => call.startsWith('storage:')));
  }
});

test('transient provider and preview failures fail closed without pretending the user signed out', async () => {
  for (const method of ['currentUser', 'getPreview'] as const) {
    const f = fixture(); f.gateway[method] = async () => { throw new ApiError(503, 'private provider diagnostics'); };
    const response = await f.run();
    assert.equal(response.status, 503); assert.equal(response.headers.get('location'), null);
    assert.deepEqual(await response.json(), { message: 'Brief unavailable.' });
    assert.ok(!f.calls.some(call => call.startsWith('storage:')));
  }
  const revoked = fixture(); revoked.gateway.currentUser = async () => { throw new ApiError(401, 'private revoked token'); };
  const denied = await revoked.run('?asset=brief.js');
  assert.equal(denied.status, 401); assert.doesNotMatch(await denied.text(), /revoked token/);
  const shell = await revoked.run();
  assert.equal(shell.status, 401); assert.equal(await shell.text(), platformBriefSignInHtml);
});

test('only exact route, origin, methods and one known asset parameter are accepted', async () => {
  for (const query of ['?asset=', '?asset=..%2Findex.html', '?asset=%252e%252e%252findex.html', '?asset=assets%5Cenquiries.png',
    '?asset=brief.js&asset=brief.css', '?asset=index.html&token=secret', '?asset=constructor', '?asset=__proto__', '?ASSET=index.html', '?asset=assets/enquiries.png/extra', '?asset=INDEX.HTML']) {
    const f = fixture(); assert.equal((await f.run(query)).status, 404, query); assert.deepEqual(f.calls, []);
  }
  for (const url of [config.origin + '/api/admin/platform-brief/extra', 'https://foreign.example.test' + platformBriefPath]) {
    const f = fixture(); assert.equal((await handlePlatformBrief(new Request(url), config, f.gateway, f.storage, manifest)).status, 404);
    assert.deepEqual(f.calls, []);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const f = fixture(), response = await f.run('', method);
    assert.equal(response.status, 405); assert.equal(response.headers.get('allow'), 'GET, HEAD'); assert.deepEqual(f.calls, []);
  }
});

test('validated exact Vercel deployment origin is accepted without trusting arbitrary deployments', async () => {
  const f = fixture(), deployed = { ...config, deploymentOrigin: 'https://eco-reviewed.vercel.app' };
  assert.equal((await handlePlatformBrief(new Request(deployed.deploymentOrigin + platformBriefPath), deployed, f.gateway, f.storage, manifest)).status, 200);
});

test('an unconfigured or malformed immutable manifest cannot read private storage', async () => {
  for (const change of [{ size: 0 }, { size: -1 }, { size: 1.5 }, { size: platformBriefMaximumBytes + 1 },
    { sha256: '0'.repeat(64) }, { sha256: 'A'.repeat(64) }, { sha256: 'invalid' }, { contentType: 'application/xml' }]) {
    const f = fixture(), value = { ...manifest, assets: { ...manifest.assets, 'index.html': { ...manifest.assets['index.html'], ...change } } };
    assert.equal((await f.run('', 'GET', value)).status, 503); assert.deepEqual(f.calls, ['user', 'preview']);
  }
  for (const prefix of ['../private', 'versions/../../private', '/versions/synthetic-v1', 'versions/synthetic-v1?x=1', 'versions/synthetic-v1/']) {
    const f = fixture(); assert.equal((await f.run('', 'GET', { ...manifest, prefix })).status, 503);
    assert.deepEqual(f.calls, ['user', 'preview']);
  }
});

test('MIME, actual size and SHA256 are all verified before any bytes are returned', async () => {
  for (const content of [
    { bytes: bytes['index.html'], contentType: 'application/javascript' },
    { bytes: Buffer.alloc(bytes['index.html'].length + 1), contentType: 'text/html' },
    { bytes: Buffer.alloc(bytes['index.html'].length - 1), contentType: 'text/html' },
    { bytes: Buffer.alloc(bytes['index.html'].length), contentType: 'text/html' },
  ]) {
    const f = fixture(); f.storage.read = async () => content;
    const response = await f.run(); assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { message: 'Brief unavailable.' });
  }
  const f = fixture(); f.storage.read = async () => { throw new Error('private storage token'); };
  const response = await f.run(); assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /token/);
});

test('all statuses remain private and session cookie refresh survives the document response', async () => {
  const cases = [
    { user: admin, status: 200, connectionPolicy: "connect-src 'self'" },
    { user: { ...admin, isAdmin: false }, status: 403, connectionPolicy: "connect-src 'none'" },
    { user: null, status: 401, connectionPolicy: "connect-src 'self'" },
  ];
  for (const value of cases) {
    const f = fixture(value.user);
    f.gateway.cookies.push('eco-auth=synthetic-refresh; HttpOnly; Secure; SameSite=Strict; Path=/');
    const response = await f.run();
    assert.equal(response.status, value.status);
    assert.match(response.headers.get('cache-control')!, /private, no-store/);
    assert.equal(response.headers.get('cdn-cache-control'), 'no-store');
    assert.equal(response.headers.get('vercel-cdn-cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(response.headers.get('content-security-policy')!, /default-src 'none'/);
    assert.ok(response.headers.get('content-security-policy')!.split('; ').includes(value.connectionPolicy));
    assert.match(response.headers.get('set-cookie')!, /eco-auth=synthetic-refresh/);
  }
});

test('only HTML documents permit same-origin API checks; private assets and error responses keep connect-src none', async () => {
  const anonymous = fixture(null), shell = await anonymous.run();
  assert.equal(shell.status, 401);
  const shellPolicy = shell.headers.get('content-security-policy')!;
  assert.match(shellPolicy, /connect-src 'self'/);
  assert.match(shellPolicy, /style-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(shellPolicy, /unsafe-inline|connect-src 'none'/);
  for (const user of [admin, { ...admin, isAdmin: false }, null]) {
    for (const name of platformBriefAssetNames) {
      if (!user && name === 'index.html') continue;
      const response = await fixture(user).run('?asset=' + encodeURIComponent(name));
      const policy = response.headers.get('content-security-policy')!;
      const document = Boolean(user?.isAdmin && name === 'index.html');
      assert.match(policy, document ? /connect-src 'self'/ : /connect-src 'none'/, name);
      assert.doesNotMatch(policy, document ? /connect-src 'none'|unsafe-inline/ : /connect-src 'self'|unsafe-inline/, name);
    }
  }
  const unavailable = fixture(); unavailable.gateway.currentUser = async () => { throw new ApiError(503, 'Unavailable'); };
  const error = await unavailable.run();
  assert.equal(error.status, 503);
  assert.match(error.headers.get('content-security-policy')!, /connect-src 'none'/);
  assert.doesNotMatch(await error.text(), /SIGN IN TO ECO/);
});

test('HEAD authenticates and verifies the same asset without returning any body', async () => {
  for (const user of [admin, null, { ...admin, isAdmin: false }]) {
    const f = fixture(user), response = await f.run('?asset=assets%2Fenquiries.png', 'HEAD');
    assert.equal(response.status, user?.isAdmin ? 200 : user ? 403 : 401);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
    if (user?.isAdmin) assert.equal(response.headers.get('content-length'), String(bytes['assets/enquiries.png'].length));
  }
});
