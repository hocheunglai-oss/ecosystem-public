import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import entrypoint from '../api/admin/platform-brief-draft.ts';
import { ecoPlatformBriefDraftBucket } from '../config/ecoPrivateStorage.mjs';
import { PLATFORM_BRIEF_DRAFT_MAX_BYTES, PLATFORM_BRIEF_DRAFT_PATH } from '../shared/platformBriefDraft.ts';
import type { AuthConfig } from '../server/auth/config.ts';
import {
  createPlatformBriefDraftStorage,
  servePlatformBriefDraft,
  type PlatformBriefDraftDependencies,
} from '../server/platformBriefDraft/node.ts';

const config: AuthConfig = { origin: 'https://eco.example.test', supabaseUrl: 'https://example.supabase.co', publishableKey: 'synthetic-public',
  secretKey: 'synthetic-private-key', rateLimitSecret: 'synthetic-rate-secret-not-real-123', secureCookies: true };

test('draft and backup entrypoints load in native emitted Node with the unchanged private rules module', { timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const output = await mkdtemp(join(tmpdir(), 'eco-brief-native-'));
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.server.json', '--noEmit', 'false',
      '--rewriteRelativeImportExtensions', '--rootDir', root, '--outDir', output], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    // Vercel traces the static MJS dependency separately from TypeScript emit.
    await mkdir(join(output, 'config'), { recursive: true });
    await copyFile(join(root, 'config/ecoPrivateStorage.mjs'), join(output, 'config/ecoPrivateStorage.mjs'));
    await writeFile(join(output, 'package.json'), JSON.stringify({ type: 'module' }));
    await symlink(join(root, 'node_modules'), join(output, 'node_modules'), 'dir');
    const smoke = join(output, 'native-brief-smoke.mjs');
    await writeFile(smoke, `
import assert from 'node:assert/strict';
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw Error('NETWORK_FORBIDDEN'); };
const [{default: draft}, {handleBackupDownloads}, rules] = await Promise.all([
  import('./api/admin/platform-brief-draft.js'), import('./server/backup/handler.js'), import('./config/ecoPrivateStorage.mjs'),
]);
assert.equal(typeof draft, 'function');
assert.equal(typeof handleBackupDownloads, 'function');
assert.equal(rules.classifyEcoPrivateBriefObject(rules.ecoPlatformBriefBucket, 'versions/synthetic-v1/brief.css', 1, 'text/css'), 'published');
let body;
const response = {statusCode:200,setHeader(){},end(value){body=value;}};
await draft({method:'GET',url:'/api/admin/platform-brief-draft',headers:{}}, response, {});
assert.equal(response.statusCode,503);
assert.deepEqual(JSON.parse(body),{message:'Draft unavailable.'});
assert.equal(networkCalls,0);
assert.equal(typeof window,'undefined');
console.log('Native brief runtime passed.');
`);
    const options = { cwd: output, encoding: 'utf8' as const, stdio: 'pipe' as const,
      env: { PATH: process.env.PATH ?? '', LANG: 'C', TZ: 'UTC' } };
    assert.match(execFileSync(process.execPath, [smoke], options), /Native brief runtime passed/);
    await rm(join(output, 'config/ecoPrivateStorage.mjs'));
    assert.throws(() => execFileSync(process.execPath, [smoke], options), /ERR_MODULE_NOT_FOUND/);
  } finally { await rm(output, { recursive: true, force: true }); }
});
const ownerId = '10000000-0000-4000-8000-000000000001', baseVersion = 'versions/synthetic-v1';
const prefix = `drafts/${baseVersion}/${ownerId}`, path = `${prefix}/000000000001.json`;
const bytes = Buffer.from(JSON.stringify({ baseVersion, revision: 1, blocks: { 'introduction-1': 'Draft text.' } }));
type Bucket = Parameters<typeof createPlatformBriefDraftStorage>[1];
const fetcher = (implementation: (url: string, init: RequestInit) => Promise<Response>) => implementation as typeof fetch;

function bucket(change: Partial<Bucket> = {}): Bucket {
  return {
    list: async () => ({ data: [{ id: 'synthetic-object', name: '000000000001.json', metadata: { size: bytes.length, mimetype: 'application/json' } }], error: null }),
    upload: async uploadPath => ({ data: { id: 'synthetic-object', path: uploadPath, fullPath: `${ecoPlatformBriefDraftBucket}/${uploadPath}` }, error: null }),
    ...change,
  };
}

test('latest lists exactly one descending filename and bounded read uses only the private authenticated bucket URL', async () => {
  let listed = 0, fetched = 0;
  const storage = createPlatformBriefDraftStorage(config, bucket({ list: async (scope, options) => {
    listed++; assert.equal(scope, prefix); assert.deepEqual(options, { limit: 1, offset: 0, sortBy: { column: 'name', order: 'desc' } });
    return { data: [{ id: 'synthetic-object', name: '000000000001.json', metadata: { size: bytes.length, mimetype: 'application/json' } }], error: null };
  } }), fetcher(async (url, init) => {
    fetched++; assert.equal(url, `${config.supabaseUrl}/storage/v1/object/authenticated/${ecoPlatformBriefDraftBucket}/${path}`);
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.equal(init.cache, 'no-store'); assert.ok(init.signal);
    const headers = new Headers(init.headers); assert.equal(headers.get('authorization'), `Bearer ${config.secretKey}`);
    assert.equal(headers.get('apikey'), config.secretKey); assert.equal(headers.get('accept-encoding'), 'identity');
    return new Response(bytes, { headers: { 'content-type': 'application/json', 'content-length': String(bytes.length) } });
  }));
  assert.deepEqual(await storage.latest(prefix), { name: '000000000001.json', size: bytes.length });
  const value = await storage.read(path, bytes.length);
  assert.deepEqual(Buffer.from(value.bytes), bytes); assert.equal(value.contentType, 'application/json');
  assert.equal(listed, 1); assert.equal(fetched, 1);
});

test('create sends exact JSON options, validates the provider path and maps provider duplicate to a conflict result', async () => {
  let uploaded = 0;
  const storage = createPlatformBriefDraftStorage(config, bucket({ upload: async (uploadPath, body, options) => {
    uploaded++; assert.equal(uploadPath, path); assert.deepEqual(Buffer.from(body), bytes);
    assert.deepEqual(options, { contentType: 'application/json', cacheControl: '0', upsert: false });
    return { data: { id: 'synthetic-object', path: uploadPath, fullPath: `${ecoPlatformBriefDraftBucket}/${uploadPath}` }, error: null };
  } }));
  assert.equal(await storage.create(path, bytes), true); assert.equal(uploaded, 1);

  for (const error of [{ status: 400, statusCode: '400', code: 'ResourceAlreadyExists' }, { status: 409 }, { statusCode: '409' }]) {
    const duplicate = createPlatformBriefDraftStorage(config, bucket({ upload: async () => ({ data: null, error }) }));
    assert.equal(await duplicate.create(path, bytes), false);
  }
  const providerFailure = createPlatformBriefDraftStorage(config, bucket({ upload: async () => ({ data: null, error: { status: 400, code: 'InvalidMimeType' } }) }));
  await assert.rejects(providerFailure.create(path, bytes));
  for (const data of [{ path, fullPath: `wrong/${path}` }, { path: `${path}.changed`, fullPath: `${ecoPlatformBriefDraftBucket}/${path}` }, null]) {
    const invalid = createPlatformBriefDraftStorage(config, bucket({ upload: async () => ({ data, error: null }) }));
    await assert.rejects(invalid.create(path, bytes));
  }
});

test('unexpected latest objects, folders, MIME and sizes fail closed instead of skipping to an older revision', async () => {
  const badItems = [
    { id: 'x', name: 'unexpected.json', metadata: { size: bytes.length, mimetype: 'application/json' } },
    { id: null, name: '000000000001.json', metadata: null },
    { id: 'x', name: '000000000001.json', metadata: { size: bytes.length, mimetype: 'text/plain' } },
    { id: 'x', name: '000000000001.json', metadata: { size: 0, mimetype: 'application/json' } },
    { id: 'x', name: '000000000001.json', metadata: { size: PLATFORM_BRIEF_DRAFT_MAX_BYTES + 1, mimetype: 'application/json' } },
  ];
  for (const item of badItems) {
    const storage = createPlatformBriefDraftStorage(config, bucket({ list: async () => ({ data: [item], error: null }) }));
    await assert.rejects(storage.latest(prefix));
  }
  const tooMany = createPlatformBriefDraftStorage(config, bucket({ list: async () => ({ data: [badItems[0], badItems[0]], error: null }) }));
  await assert.rejects(tooMany.latest(prefix));
});

test('path, length, redirect, encoding and streamed byte validation reject provider or traversal input', async () => {
  let calls = 0;
  const storage = createPlatformBriefDraftStorage(config, bucket(), fetcher(async () => { calls++; return new Response(bytes); }));
  for (const invalid of ['../private', `drafts/${baseVersion}/../${ownerId}/000000000001.json`, `${path}?token=x`, '/' + path]) {
    await assert.rejects(storage.read(invalid, bytes.length)); await assert.rejects(storage.create(invalid, bytes));
  }
  for (const size of [0, -1, 1.5, PLATFORM_BRIEF_DRAFT_MAX_BYTES + 1]) await assert.rejects(storage.read(path, size));
  assert.equal(calls, 0);

  const responses: Array<() => Response> = [
    () => new Response('private diagnostics', { status: 404 }),
    () => new Response(null, { status: 302, headers: { location: 'https://foreign.example.test' } }),
    () => new Response(null, { status: 200 }),
    () => new Response(bytes, { headers: { 'content-length': String(bytes.length + 1) } }),
    () => new Response(bytes, { headers: { 'content-encoding': 'gzip' } }),
    () => { const response = new Response(bytes); Object.defineProperty(response, 'redirected', { value: true }); return response; },
    () => { const response = new Response(bytes); Object.defineProperty(response, 'url', { value: 'https://foreign.example.test/private' }); return response; },
  ];
  for (const response of responses) await assert.rejects(createPlatformBriefDraftStorage(config, bucket(), fetcher(async () => response())).read(path, bytes.length));
});

test('list, create, fetch and response-body operations all have bounded deadlines', async () => {
  const keeper = setTimeout(() => {}, 250);
  try {
    const never = new Promise<never>(() => {});
    await assert.rejects(createPlatformBriefDraftStorage(config, bucket({ list: async () => never }), fetch, 10).latest(prefix));
    await assert.rejects(createPlatformBriefDraftStorage(config, bucket({ upload: async () => never }), fetch, 10).create(path, bytes));
    await assert.rejects(createPlatformBriefDraftStorage(config, bucket(), fetcher(async () => never), 10).read(path, bytes.length));
    let cancelled = false;
    const stalled = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    await assert.rejects(createPlatformBriefDraftStorage(config, bucket(), fetcher(async () => new Response(stalled)), 10).read(path, bytes.length));
    assert.equal(cancelled, true);
  } finally { clearTimeout(keeper); }
});

function dependencies(storage: PlatformBriefDraftDependencies['storage']): PlatformBriefDraftDependencies {
  return {
    configure: () => config,
    manifest: { prefix: baseVersion },
    gateway: () => ({
      cookies: ['eco-auth=synthetic; HttpOnly; Secure; Path=/', 'eco-refresh=synthetic; HttpOnly; Secure; Path=/'],
      currentUser: async () => ({ id: ownerId, email: 'admin@example.test', displayName: 'SYNTHETIC ADMIN', officeId: 'HK', officeName: 'HONG KONG',
        isAdmin: true, isActive: true, activated: true, isManager: false, isSpcTrader: false, passwordChangeSuggested: false, revision: 1 }),
      getPreview: async () => null,
    }),
    storage,
  };
}

test('Vercel entrypoint and Node adapter preserve JSON, cookies, limits and HEAD semantics', async () => {
  assert.equal(entrypoint, servePlatformBriefDraft);
  const objects = new Map<string, Uint8Array>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => { void servePlatformBriefDraft(req, res, {}, dependencies(() => ({
    latest: async scope => {
      const names = [...objects.keys()].filter(item => item.startsWith(scope + '/')).sort().reverse();
      return names[0] ? { name: names[0].slice(scope.length + 1), size: objects.get(names[0])!.length } : null;
    },
    read: async objectPath => ({ bytes: objects.get(objectPath)!, contentType: 'application/json' }),
    create: async (objectPath, body) => { if (objects.has(objectPath)) return false; objects.set(objectPath, Uint8Array.from(body)); return true; },
  }))); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const origin = `http://127.0.0.1:${address.port}`;
  try {
    const empty = await fetch(origin + PLATFORM_BRIEF_DRAFT_PATH);
    assert.equal(empty.status, 200); assert.deepEqual(await empty.json(), { ownerId, baseVersion, revision: 0, blocks: {} });
    assert.equal(empty.headers.getSetCookie().length, 2);
    const saved = await fetch(origin + PLATFORM_BRIEF_DRAFT_PATH, { method: 'POST', headers: { Origin: config.origin,
      'Content-Type': 'application/json', 'X-Eco-Request': '1' }, body: JSON.stringify({ ownerId, baseVersion, revision: 0, blocks: { 'introduction-1': 'Saved.' } }) });
    assert.equal(saved.status, 200); assert.equal((await saved.json()).revision, 1); assert.equal(objects.size, 1);
    const head = await fetch(origin + PLATFORM_BRIEF_DRAFT_PATH, { method: 'HEAD' });
    assert.equal(head.status, 405); assert.equal(head.headers.get('allow'), 'GET, POST'); assert.equal((await head.arrayBuffer()).byteLength, 0);
    const oversized = await fetch(origin + PLATFORM_BRIEF_DRAFT_PATH, { method: 'POST', headers: { Origin: config.origin,
      'Content-Type': 'application/json', 'X-Eco-Request': '1' }, body: 'x'.repeat(PLATFORM_BRIEF_DRAFT_MAX_BYTES + 1) });
    assert.equal(oversized.status, 413); assert.deepEqual(await oversized.json(), { message: 'Request too large.' });
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
