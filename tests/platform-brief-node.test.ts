import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import test from 'node:test';
import entrypoint from '../api/admin/platform-brief.ts';
import { ecoPlatformBriefBucket } from '../config/ecoConnections.ts';
import type { AuthConfig } from '../server/auth/config.ts';
import { createPlatformBriefStorage, servePlatformBrief, type PlatformBriefDependencies } from '../server/platformBrief/node.ts';
import { platformBriefAssetNames, platformBriefAssetTypes, platformBriefMaximumBytes, platformBriefPath, type PlatformBriefManifest } from '../server/platformBrief/manifest.ts';

const config: AuthConfig = { origin: 'https://eco.example.test', supabaseUrl: 'https://example.supabase.co', publishableKey: 'synthetic-public',
  secretKey: 'synthetic-private-key', rateLimitSecret: 'synthetic-rate-secret-not-real-123', secureCookies: true };
const path = 'versions/synthetic-v1/assets/enquiries.png';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 128]);
const fetcher = (implementation: (url: string, init: RequestInit) => Promise<Response>) => implementation as typeof fetch;

test('private Storage reader uses only the fixed authenticated bucket URL and server credential', async () => {
  const storage = createPlatformBriefStorage(config, fetcher(async (url, init) => {
    assert.equal(url, config.supabaseUrl + '/storage/v1/object/authenticated/' + ecoPlatformBriefBucket + '/' + path);
    assert.equal(init.redirect, 'error'); assert.equal(init.cache, 'no-store');
    assert.ok(init.signal); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + config.secretKey);
    assert.equal(new Headers(init.headers).get('apikey'), config.secretKey);
    assert.equal(new Headers(init.headers).get('accept-encoding'), 'identity');
    return new Response(png, { headers: { 'content-type': 'image/png', 'content-length': String(png.length) } });
  }));
  const result = await storage.read(path, png.length);
  assert.deepEqual(Buffer.from(result.bytes), png); assert.equal(result.contentType, 'image/png');
});

test('invalid object paths and byte limits fail before any provider request', async () => {
  let calls = 0;
  const storage = createPlatformBriefStorage(config, fetcher(async () => { calls++; return new Response(png); }));
  for (const value of ['../private', 'versions/synthetic-v1/../index.html', 'versions/synthetic-v1/unknown.txt', '/versions/synthetic-v1/index.html', 'versions/synthetic-v1/index.html?token=x']) {
    await assert.rejects(storage.read(value, png.length));
  }
  for (const size of [-1, 0, 1.5, NaN, platformBriefMaximumBytes + 1]) await assert.rejects(storage.read(path, size));
  assert.equal(calls, 0);
});

test('Storage failures, redirects, unexpected targets, encodings and declared lengths fail closed', async () => {
  const responses: (() => Response)[] = [
    () => new Response('private diagnostics', { status: 404 }),
    () => new Response(null, { status: 302, headers: { location: 'https://foreign.example.test' } }),
    () => new Response(null, { status: 200 }),
    () => new Response(png, { headers: { 'content-length': 'invalid' } }),
    () => new Response(png, { headers: { 'content-length': String(png.length + 1) } }),
    () => new Response(png, { headers: { 'content-encoding': 'gzip' } }),
    () => { const response = new Response(png); Object.defineProperty(response, 'redirected', { value: true }); return response; },
    () => { const response = new Response(png); Object.defineProperty(response, 'url', { value: 'https://foreign.example.test/secret' }); return response; },
  ];
  for (const response of responses) await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => response())).read(path, png.length));
  await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => { throw Error('provider secret'); })).read(path, png.length));
});

test('actual streamed size is bounded even without Content-Length and cancellation is requested', async () => {
  let cancelled = false;
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(png); controller.enqueue(new Uint8Array([1])); },
    cancel() { cancelled = true; },
  });
  await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => new Response(oversized))).read(path, png.length));
  assert.equal(cancelled, true);
  await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => new Response(png.subarray(0, png.length - 1)))).read(path, png.length));
});

test('multiple byte chunks preserve non-UTF8 image bytes exactly', async () => {
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(png.subarray(0, 4)); controller.enqueue(png.subarray(4)); controller.close(); } });
  const value = await createPlatformBriefStorage(config, fetcher(async () => new Response(stream, { headers: { 'content-type': 'image/png' } }))).read(path, png.length);
  assert.deepEqual(Buffer.from(value.bytes), png);
});

test('unresponsive fetches and response bodies have a bounded deadline', async () => {
  const keeper = setTimeout(() => {}, 250);
  try {
    await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => new Promise<Response>(() => {})), 10).read(path, png.length));
    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    await assert.rejects(createPlatformBriefStorage(config, fetcher(async () => new Response(stalled)), 10).read(path, png.length));
    assert.equal(cancelled, true);
  } finally { clearTimeout(keeper); }
});

function dependencies(configure: PlatformBriefDependencies['configure'] = () => config): PlatformBriefDependencies {
  const manifest: PlatformBriefManifest = { prefix: 'versions/synthetic-v1', assets: Object.fromEntries(platformBriefAssetNames.map(name => [name,
    { contentType: platformBriefAssetTypes[name], size: png.length, sha256: createHash('sha256').update(png).digest('hex') }])) as PlatformBriefManifest['assets'] };
  return { configure, manifest,
    gateway: () => ({ cookies: ['eco-auth=synthetic; HttpOnly; Secure; Path=/', 'eco-refresh=synthetic; HttpOnly; Secure; Path=/'],
      currentUser: async () => ({ id: '10000000-0000-4000-8000-000000000001', email: 'admin@example.test', displayName: 'SYNTHETIC ADMIN',
        officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true, isManager: false, isSpcTrader: false, passwordChangeSuggested: false, revision: 1 }), getPreview: async () => null }),
    storage: () => ({ read: async () => ({ bytes: png, contentType: 'image/png' }) }),
  };
}

test('Vercel entrypoint and Node adapter preserve binary bodies, headers and rotated cookies', async () => {
  assert.equal(entrypoint, servePlatformBrief);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => { void servePlatformBrief(req, res, {}, dependencies()); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + platformBriefPath + '?asset=assets%2Fenquiries.png');
    assert.equal(response.status, 200); assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.getSetCookie().length, 2);
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.match(response.headers.get('cache-control')!, /no-store/);
    const head = await fetch('http://127.0.0.1:' + address.port + platformBriefPath + '?asset=assets%2Fenquiries.png', { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('unconfigured Node entrypoint returns only a private generic error', async () => {
  const server = createServer((req, res) => { void servePlatformBrief(req, res, {}, dependencies(() => { throw Error('private environment secret'); })); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + platformBriefPath);
    assert.equal(response.status, 503); assert.deepEqual(await response.json(), { message: 'Brief unavailable.' });
    assert.match(response.headers.get('cache-control')!, /private, no-store/);
    assert.equal(response.headers.get('vary'), 'Cookie');
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('Node adapter preserves same-origin framing only for the verified embedded document', async () => {
  const deps = dependencies();
  deps.storage = () => ({ read: async (_path, _maximumBytes) => ({ bytes: png, contentType: 'text/html' }) });
  const server = createServer((req, res) => { void servePlatformBrief(req, res, {}, deps); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(origin + platformBriefPath + '?embed=1', { method });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'self'/);
      assert.equal(response.headers.getSetCookie().length, 2);
      assert.match(response.headers.get('cache-control')!, /private, no-store/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'HEAD' ? Buffer.alloc(0) : png);
    }
    for (const query of ['', '?asset=index.html', '?embed=1&asset=index.html']) {
      const response = await fetch(origin + platformBriefPath + query);
      assert.equal(response.status, query.includes('&') ? 404 : 200);
      assert.equal(response.headers.get('x-frame-options'), 'DENY');
      assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    }
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
