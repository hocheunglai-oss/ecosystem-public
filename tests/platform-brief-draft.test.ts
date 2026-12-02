import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccessUser, RolePreview } from '../shared/access.ts';
import {
  PLATFORM_BRIEF_DRAFT_MAX_BYTES,
  PLATFORM_BRIEF_DRAFT_PATH,
  type PlatformBriefDraft,
  type PlatformBriefDraftRecord,
} from '../shared/platformBriefDraft.ts';
import type { AuthConfig } from '../server/auth/config.ts';
import { ApiError } from '../server/auth/validation.ts';
import {
  handlePlatformBriefDraft,
  type PlatformBriefDraftGateway,
  type PlatformBriefDraftStorage,
} from '../server/platformBriefDraft/handler.ts';
import { platformBriefDraft, platformBriefDraftRecord } from '../server/platformBriefDraft/validation.ts';

const config: AuthConfig = { origin: 'https://eco.example.test', deploymentOrigin: 'https://eco-preview.example.test',
  supabaseUrl: 'https://example.supabase.co', publishableKey: 'synthetic-public', secretKey: 'synthetic-secret',
  rateLimitSecret: 'synthetic-rate-secret-not-real-123', secureCookies: true };
const manifest = { prefix: 'versions/synthetic-v1' };
const admin: AccessUser = { id: '10000000-0000-4000-8000-000000000001', email: 'admin@example.test', displayName: 'SYNTHETIC ADMIN',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true, isManager: false,
  isSpcTrader: false, passwordChangeSuggested: false, revision: 1 };
const otherAdmin: AccessUser = { ...admin, id: '20000000-0000-4000-8000-000000000002', email: 'other@example.test' };
const expectedPrefix = `drafts/${manifest.prefix}/${admin.id}`;

function memoryStorage() {
  const objects = new Map<string, Uint8Array>(), calls: string[] = [];
  const storage: PlatformBriefDraftStorage = {
    async latest(prefix) {
      calls.push(`latest:${prefix}`);
      const names = [...objects.keys()].filter(path => path.startsWith(prefix + '/')).map(path => path.slice(prefix.length + 1)).sort().reverse();
      const name = names[0]; return name ? { name, size: objects.get(`${prefix}/${name}`)!.byteLength } : null;
    },
    async read(path, maximumBytes) {
      calls.push(`read:${path}:${maximumBytes}`); const bytes = objects.get(path); if (!bytes) throw new Error('missing');
      return { bytes, contentType: 'application/json' };
    },
    async create(path, bytes) {
      calls.push(`create:${path}`); if (objects.has(path)) return false; objects.set(path, Uint8Array.from(bytes)); return true;
    },
  };
  return { storage, objects, calls };
}

function fixture(user: AccessUser | null = admin, preview: RolePreview | null = null, memory = memoryStorage()) {
  const authCalls: string[] = [];
  const gateway: PlatformBriefDraftGateway = {
    cookies: [],
    currentUser: async () => { authCalls.push('user'); return user; },
    getPreview: async () => { authCalls.push('preview'); return preview; },
  };
  const request = (method = 'GET', value?: unknown, headers: Record<string, string> = {}) => new Request(config.origin + PLATFORM_BRIEF_DRAFT_PATH, {
    method,
    headers: value === undefined ? headers : { Origin: config.origin, 'Content-Type': 'application/json', 'X-Eco-Request': '1', ...headers },
    body: value === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value),
  });
  const run = (method = 'GET', value?: unknown, headers?: Record<string, string>) =>
    handlePlatformBriefDraft(request(method, value, headers), config, gateway, memory.storage, manifest);
  return { ...memory, gateway, authCalls, request, run };
}

const draft = (change: Partial<PlatformBriefDraft> = {}): PlatformBriefDraft => ({
  ownerId: admin.id, baseVersion: manifest.prefix, revision: 0, blocks: { 'introduction-1': 'First draft.' }, ...change,
});

test('empty GET is owner-scoped and returns revision zero without reading an object', async () => {
  const f = fixture(); f.gateway.cookies.push('eco-auth=rotated; HttpOnly; Secure; SameSite=Strict; Path=/');
  const response = await f.run();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ownerId: admin.id, baseVersion: manifest.prefix, revision: 0, blocks: {} });
  assert.deepEqual(f.authCalls, ['user', 'preview']);
  assert.deepEqual(f.calls, [`latest:${expectedPrefix}`]);
  assert.match(response.headers.get('cache-control')!, /private, no-store/);
  assert.equal(response.headers.get('vary'), 'Cookie');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('set-cookie')!, /eco-auth=rotated/);
  assert.doesNotMatch(await (await f.run()).text(), /synthetic-secret/);
});

test('POST creates immutable numbered records and GET loads only the current owner and base version', async () => {
  const memory = memoryStorage(), f = fixture(admin, null, memory);
  const first = await f.run('POST', draft());
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ...draft(), revision: 1 });
  const firstPath = `${expectedPrefix}/000000000001.json`;
  assert.deepEqual(JSON.parse(Buffer.from(memory.objects.get(firstPath)!).toString('utf8')), {
    baseVersion: manifest.prefix, revision: 1, blocks: { 'introduction-1': 'First draft.' },
  });
  assert.equal(memory.objects.get(firstPath) && Buffer.from(memory.objects.get(firstPath)!).toString().includes('ownerId'), false);

  const secondInput = draft({ revision: 1, blocks: { 'analysis-question-1': 'What should we measure?', 'introduction-1': '' } });
  const second = await f.run('POST', secondInput);
  assert.equal(second.status, 200); assert.deepEqual(await second.json(), { ...secondInput, revision: 2 });
  assert.equal(memory.objects.size, 2); assert.ok(memory.objects.has(`${expectedPrefix}/000000000002.json`));
  const loaded = await f.run(); assert.deepEqual(await loaded.json(), { ...secondInput, revision: 2 });

  const other = fixture(otherAdmin, null, memory), otherResult = await other.run();
  assert.deepEqual(await otherResult.json(), { ownerId: otherAdmin.id, baseVersion: manifest.prefix, revision: 0, blocks: {} });
  assert.ok(memory.objects.has(firstPath), 'another account never overwrites the first owner history');
});

test('account switch, base-version change, stale revision and create race all return conflict without overwrite', async () => {
  const f = fixture();
  assert.equal((await f.run('POST', draft({ ownerId: otherAdmin.id }))).status, 409);
  assert.equal((await f.run('POST', draft({ baseVersion: 'versions/older-v1' }))).status, 409);
  assert.deepEqual(f.calls, [], 'scope preconditions fail before storage');

  assert.equal((await f.run('POST', draft())).status, 200);
  const before = new Map(f.objects);
  const stale = await f.run('POST', draft({ revision: 0, blocks: { 'introduction-1': 'stale' } }));
  assert.equal(stale.status, 409); assert.deepEqual(f.objects, before);

  const race = fixture(); race.storage.create = async () => false;
  const raced = await race.run('POST', draft());
  assert.equal(raced.status, 409); assert.deepEqual(await raced.json(), { message: 'Draft changed. Reload and try again.' });
});

test('only a real active, activated administrator outside VIEW AS reaches owner storage', async () => {
  const denied: Array<[AccessUser | null, RolePreview | null, number]> = [
    [null, null, 401], [{ ...admin, isActive: false }, null, 401], [{ ...admin, activated: false }, null, 401],
    [{ ...admin, isAdmin: false }, null, 403], [admin, { role: 'admin', officeId: 'HK', officeName: 'HONG KONG', readOnly: true }, 403],
    [admin, { role: 'trader', officeId: 'HK', officeName: 'HONG KONG', readOnly: true }, 403],
  ];
  for (const [user, preview, status] of denied) {
    const f = fixture(user, preview); const response = await f.run();
    assert.equal(response.status, status); assert.deepEqual(f.calls, []);
  }
  const f = fixture(); f.gateway.currentUser = async () => { throw new ApiError(503, 'private provider diagnostics'); };
  const unavailable = await f.run(); assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { message: 'Draft unavailable.' });
});

test('route, method, CSRF, content type and request byte boundaries fail closed', async () => {
  const f = fixture();
  for (const url of [config.origin + PLATFORM_BRIEF_DRAFT_PATH + '?owner=' + admin.id,
    config.origin + PLATFORM_BRIEF_DRAFT_PATH + '/extra', 'https://foreign.example.test' + PLATFORM_BRIEF_DRAFT_PATH]) {
    assert.equal((await handlePlatformBriefDraft(new Request(url), config, f.gateway, f.storage, manifest)).status, 404);
  }
  for (const method of ['PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const response = await handlePlatformBriefDraft(new Request(config.origin + PLATFORM_BRIEF_DRAFT_PATH, { method }), config, f.gateway, f.storage, manifest);
    assert.equal(response.status, 405); assert.equal(response.headers.get('allow'), 'GET, POST');
  }
  for (const headers of [{ Origin: 'https://foreign.example.test' }, { 'X-Eco-Request': '0' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const response = await f.run('POST', JSON.stringify(draft()), { Origin: config.origin, 'Content-Type': 'application/json', 'X-Eco-Request': '1', ...headers });
    assert.equal(response.status, 403);
  }
  assert.equal((await f.run('POST', JSON.stringify(draft()), { Origin: config.origin, 'Content-Type': 'text/plain', 'X-Eco-Request': '1' })).status, 415);
  const huge = JSON.stringify(draft({ blocks: { 'introduction-1': 'x'.repeat(PLATFORM_BRIEF_DRAFT_MAX_BYTES) } }));
  assert.ok(Buffer.byteLength(huge) > PLATFORM_BRIEF_DRAFT_MAX_BYTES);
  assert.equal((await f.run('POST', huge)).status, 413);
});

test('text contract permits empty and literal markup but rejects extra fields, bad IDs, controls and UTF-8 overflow', () => {
  assert.deepEqual(platformBriefDraft(draft({ blocks: { 'analysis-question-1': '', 'introduction-1': '<script>literal</script>' } })).blocks,
    { 'analysis-question-1': '', 'introduction-1': '<script>literal</script>' });
  const invalid: unknown[] = [
    { ...draft(), extra: true }, draft({ ownerId: 'not-a-uuid' }), draft({ revision: -1 }), draft({ blocks: { '_hidden': 'x' } }),
    draft({ blocks: { 'Introduction-1': 'x' } }), draft({ blocks: { ['a'.repeat(65)]: 'x' } }), draft({ blocks: { 'a': 'bad\u0000text' } }),
    draft({ blocks: { 'a': 'é'.repeat(4097) } }), draft({ blocks: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`b-${index}`, 'x'])) }),
  ];
  for (const value of invalid) assert.throws(() => platformBriefDraft(value));
  assert.deepEqual(platformBriefDraftRecord({ baseVersion: manifest.prefix, revision: 1, blocks: { a: 'text' } }),
    { baseVersion: manifest.prefix, revision: 1, blocks: { a: 'text' } });
  assert.throws(() => platformBriefDraftRecord(draft()), 'stored records cannot contain ownerId');
});

test('unexpected latest names and malformed, mismatched or non-JSON stored revisions fail closed', async () => {
  const cases: Array<{ name?: string; value?: unknown; contentType?: string; bytes?: Uint8Array; size?: number }> = [
    { name: 'unexpected.json' },
    { value: { baseVersion: manifest.prefix, revision: 2, blocks: {} } },
    { value: { baseVersion: 'versions/other-v1', revision: 1, blocks: {} } },
    { value: { baseVersion: manifest.prefix, revision: 1, blocks: {}, ownerId: admin.id } },
    { value: { baseVersion: manifest.prefix, revision: 1, blocks: {} }, contentType: 'text/plain' },
    { bytes: Uint8Array.from([0xff]), size: 1 },
  ];
  for (const item of cases) {
    const value: PlatformBriefDraftRecord = { baseVersion: manifest.prefix, revision: 1, blocks: {} };
    const bytes = item.bytes ?? Buffer.from(JSON.stringify(item.value ?? value));
    const storage: PlatformBriefDraftStorage = {
      latest: async () => ({ name: item.name ?? '000000000001.json', size: item.size ?? bytes.byteLength }),
      read: async () => ({ bytes, contentType: item.contentType ?? 'application/json' }), create: async () => true,
    };
    const f = fixture(); const response = await handlePlatformBriefDraft(f.request(), config, f.gateway, storage, manifest);
    assert.equal(response.status, 503); assert.deepEqual(await response.json(), { message: 'Draft unavailable.' });
  }
});
