import test from 'node:test';
import assert from 'node:assert/strict';
import { ecoConnections, ecoVerificationOrigin } from '../config/ecoConnections.ts';
import { authConfig, type AuthConfig } from '../server/auth/config.ts';
import { handleAuth } from '../server/auth/handler.ts';
import type { AuthGateway } from '../server/auth/gateway.ts';
import type { AccessUser } from '../shared/access.ts';

const rawHosts = ['ecosystem-reviewed-a123.vercel.app', 'ecosystem-reviewed-b456.vercel.app'];
const environment: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  ECO_ORIGIN: ecoConnections.productionOrigin,
  ECO_SUPABASE_URL: `https://${ecoConnections.supabaseProjectRef}.supabase.co`,
  ECO_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-only',
  ECO_SUPABASE_SECRET_KEY: 'synthetic-server-only',
  ECO_RATE_LIMIT_SECRET: 'synthetic-rate-limit-secret-'.repeat(2),
  VERCEL: '1',
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: ecoConnections.vercel.projectId,
  VERCEL_ORG_ID: ecoConnections.vercel.teamId,
  VERCEL_URL: rawHosts[0],
};
const optedEnvironment = { ...environment, ECO_VERIFICATION_ORIGIN: ecoVerificationOrigin };

test('verification host is a separate exact pin rather than a normal client target', () => {
  assert.equal(ecoVerificationOrigin, 'https://ecosystem-release-check-hocheunglai-6535s-projects.vercel.app');
  assert.equal(new URL(ecoVerificationOrigin).origin, ecoVerificationOrigin);
  assert.equal(Object.values(ecoConnections).includes(ecoVerificationOrigin), false);
});

test('without opt-in, production and preview retain their existing per-deployment origin', () => {
  for (const VERCEL_ENV of ['production', 'preview']) {
    for (const VERCEL_URL of rawHosts) {
      const config = authConfig({ ...environment, VERCEL_ENV, VERCEL_URL });
      assert.equal(config.origin, ecoConnections.productionOrigin);
      assert.equal(config.deploymentOrigin, `https://${VERCEL_URL}`);
      assert.equal(config.secureCookies, true);
    }
  }
  const withoutPlatform = { ...environment, VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_URL: undefined, VERCEL_PROJECT_ID: undefined, VERCEL_ORG_ID: undefined };
  assert.equal(authConfig(withoutPlatform).deploymentOrigin, undefined);
});

test('exact production opt-in remains stable across different immutable deployment URLs', () => {
  const first = authConfig(optedEnvironment);
  const next = authConfig({ ...optedEnvironment, VERCEL_URL: rawHosts[1] });
  assert.equal(first.deploymentOrigin, ecoVerificationOrigin);
  assert.equal(next.deploymentOrigin, ecoVerificationOrigin);
  assert.deepEqual(next, first);
  assert.equal(first.origin, ecoConnections.productionOrigin);
  assert.equal(first.secureCookies, true);
  assert.equal(first.localStaging, undefined);
});

for (const [name, ECO_VERIFICATION_ORIGIN] of [
  ['empty flag', ''],
  ['boolean-like flag', '1'],
  ['leading whitespace', ` ${ecoVerificationOrigin}`],
  ['trailing whitespace', `${ecoVerificationOrigin} `],
  ['trailing slash', `${ecoVerificationOrigin}/`],
  ['path', `${ecoVerificationOrigin}/api`],
  ['query', `${ecoVerificationOrigin}?verification=1`],
  ['fragment', `${ecoVerificationOrigin}#verification`],
  ['HTTP', ecoVerificationOrigin.replace('https:', 'http:')],
  ['uppercase host spelling', ecoVerificationOrigin.toUpperCase()],
  ['another Vercel alias', 'https://ecosystem-unreviewed.vercel.app'],
  ['foreign hostname', 'https://verification.example.test'],
  ['hostname suffix attack', `${ecoVerificationOrigin}.example.test`],
  ['wildcard', 'https://*.vercel.app'],
  ['canonical production origin', ecoConnections.productionOrigin],
] as const) {
  test(`verification opt-in fails closed for ${name}`, () => {
    assert.throws(() => authConfig({ ...environment, ECO_VERIFICATION_ORIGIN }), /AUTH_NOT_CONFIGURED/);
  });
}

const invalidPlatformEnvironments: [string, NodeJS.ProcessEnv][] = [
  ['wrong project', { VERCEL_PROJECT_ID: 'prj_unrelated' }],
  ['missing project', { VERCEL_PROJECT_ID: undefined }],
  ['wrong team', { VERCEL_ORG_ID: 'team_unrelated' }],
  ['missing team', { VERCEL_ORG_ID: undefined }],
  ['preview environment', { VERCEL_ENV: 'preview' }],
  ['development environment', { VERCEL_ENV: 'development' }],
  ['missing environment', { VERCEL_ENV: undefined }],
  ['noncanonical application origin', { ECO_ORIGIN: 'https://another.example.test' }],
  ['foreign database', { ECO_SUPABASE_URL: 'https://unrelated.supabase.co' }],
  ['missing immutable hostname', { VERCEL_URL: undefined }],
  ['empty immutable hostname', { VERCEL_URL: '' }],
  ['immutable URL with scheme', { VERCEL_URL: 'https://' + rawHosts[0] }],
  ['immutable URL with path', { VERCEL_URL: rawHosts[0] + '/api' }],
  ['immutable URL with port', { VERCEL_URL: rawHosts[0] + ':443' }],
  ['immutable URL with query', { VERCEL_URL: rawHosts[0] + '?verification=1' }],
  ['immutable foreign hostname', { VERCEL_URL: 'unrelated.example.test' }],
  ['immutable hostname suffix attack', { VERCEL_URL: rawHosts[0] + '.example.test' }],
  ['immutable hostname with whitespace', { VERCEL_URL: rawHosts[0] + ' ' }],
  ['immutable hostname with newline', { VERCEL_URL: rawHosts[0] + '\n' }],
];
for (const [name, change] of invalidPlatformEnvironments) {
  test(`verification opt-in requires the pinned production context: ${name}`, () => {
    assert.throws(() => authConfig({ ...optedEnvironment, ...change }), /AUTH_NOT_CONFIGURED/);
  });
}

test('the verification origin is rejected in otherwise valid isolated local staging', () => {
  const local = { ...environment, ECO_LOCAL_STAGING: '1', ECO_ORIGIN: 'http://127.0.0.1:4317',
    ECO_SUPABASE_URL: 'http://127.0.0.1:30404', VERCEL: undefined, VERCEL_ENV: undefined,
    VERCEL_PROJECT_ID: undefined, VERCEL_ORG_ID: undefined, VERCEL_URL: undefined };
  assert.equal(authConfig(local).localStaging, true);
  assert.throws(() => authConfig({ ...local, ECO_VERIFICATION_ORIGIN: ecoVerificationOrigin }), /AUTH_NOT_CONFIGURED/);
});

const user: AccessUser = { id: '11111111-1111-4111-8111-111111111111', email: 'person@example.test', displayName: 'SYNTHETIC PERSON',
  officeId: 'HK', officeName: 'HONG KONG', isAdmin: false, isManager: false, isSpcTrader: false,
  isActive: true, activated: true, passwordChangeSuggested: false, revision: 1 };
const providerCookie = 'eco-auth=synthetic-only; Path=/; HttpOnly; Secure; SameSite=Strict';
function fixture(current: AccessUser | null = user) {
  const calls: string[] = [];
  const gateway = {
    cookies: [] as string[],
    currentUser: async () => { calls.push('current'); return current; },
    getPreview: async () => null,
    consumeLoginAttempt: async () => { calls.push('limit'); },
    signIn: async () => { calls.push('login'); gateway.cookies.push(providerCookie); },
    signOut: async () => { calls.push('logout'); },
  } as AuthGateway;
  return { gateway, calls };
}
function loginRequest(targetOrigin: string, extra: Record<string, string | null> = {}) {
  const headers = new Headers({ Origin: targetOrigin, 'X-Eco-Request': '1', 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' });
  for (const [key, value] of Object.entries(extra)) {
    if (value === null) headers.delete(key);
    else headers.set(key, value);
  }
  return new Request(targetOrigin + '/api/access/login', { method: 'POST', headers,
    body: JSON.stringify({ email: user.email, password: 'Synthetic Password 8' }) });
}

for (const origin of [ecoConnections.productionOrigin, ecoVerificationOrigin]) {
  test(`normal authenticated login remains available on ${new URL(origin).hostname}`, async () => {
    const f = fixture();
    const response = await handleAuth(loginRequest(origin), authConfig(optedEnvironment), f.gateway);
    assert.equal(response.status, 200);
    assert.deepEqual(f.calls, ['limit', 'login', 'current']);
    assert.deepEqual(await response.json(), { user });
    assert.match(response.headers.get('cache-control')!, /private, no-store/);
    assert.equal(response.headers.get('set-cookie'), providerCookie);
    assert.doesNotMatch(response.headers.get('set-cookie')!, /Domain=/i);
  });

  for (const [name, headers, status] of [
    ['foreign origin', { Origin: 'https://attacker.example.test' }, 403],
    ['another Vercel alias', { Origin: 'https://other.vercel.app' }, 403],
    ['missing origin', { Origin: null }, 403],
    ['opaque origin', { Origin: 'null' }, 403],
    ['missing request marker', { 'X-Eco-Request': null }, 403],
    ['wrong request marker', { 'X-Eco-Request': '0' }, 403],
    ['cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }, 403],
    ['form content type', { 'Content-Type': 'application/x-www-form-urlencoded' }, 415],
    ['missing content type', { 'Content-Type': null }, 415],
  ] as const) {
    test(`${new URL(origin).hostname} retains the login guard for ${name}`, async () => {
      const f = fixture();
      const response = await handleAuth(loginRequest(origin, headers), authConfig(optedEnvironment), f.gateway);
      assert.equal(response.status, status);
      assert.deepEqual(f.calls, []);
      assert.equal(response.headers.get('set-cookie'), null);
    });
  }

  test(`${new URL(origin).hostname} does not grant an anonymous session`, async () => {
    const f = fixture(null);
    const response = await handleAuth(new Request(origin + '/api/access/session'), authConfig(optedEnvironment), f.gateway);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { user: null });
    assert.equal(response.headers.get('set-cookie'), null);
  });
}

test('opting into the stable alias intentionally rejects raw deployment-origin POSTs', async () => {
  for (const VERCEL_URL of rawHosts) {
    const rawOrigin = 'https://' + VERCEL_URL;
    const before = fixture();
    assert.equal((await handleAuth(loginRequest(rawOrigin), authConfig({ ...environment, VERCEL_URL }), before.gateway)).status, 200);
    const after = fixture();
    assert.equal((await handleAuth(loginRequest(rawOrigin), authConfig({ ...optedEnvironment, VERCEL_URL }), after.gateway)).status, 403);
    assert.deepEqual(after.calls, []);
  }
});

test('a permitted alias cannot use cross-site fetches to bypass the canonical CSRF guard', async () => {
  const f = fixture();
  const response = await handleAuth(loginRequest(ecoConnections.productionOrigin, { Origin: ecoVerificationOrigin, 'Sec-Fetch-Site': 'cross-site' }), authConfig(optedEnvironment), f.gateway);
  assert.equal(response.status, 403);
  assert.deepEqual(f.calls, []);
});
