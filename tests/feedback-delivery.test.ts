import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { ecoConnections } from '../config/ecoConnections.ts';
import { serveFeedbackDelivery, verifyMailWorker } from '../server/admin/feedbackDelivery.ts';

const peer = ecoConnections.feedbackDelivery;
const host = new URL(ecoConnections.productionOrigin).host;
const claims = {
  iss: 'https://oidc.vercel.com/' + peer.teamSlug, aud: ecoConnections.productionOrigin + peer.path,
  sub: 'owner:' + peer.teamSlug + ':project:' + peer.projectName + ':environment:production',
  environment: 'production', project_id: peer.projectId, owner_id: ecoConnections.vercel.teamId,
};
const env = {
  VERCEL_ENV: 'production', VERCEL_PROJECT_ID: ecoConnections.vercel.projectId, VERCEL_ORG_ID: ecoConnections.vercel.teamId,
  ECO_ORIGIN: ecoConnections.productionOrigin, ECO_SUPABASE_URL: 'https://' + ecoConnections.supabaseProjectRef + '.supabase.co',
  ECO_SUPABASE_PUBLISHABLE_KEY: 'mock', ECO_SUPABASE_SECRET_KEY: 'mock', ECO_RATE_LIMIT_SECRET: randomUUID(),
};

test('the production mail worker must present its own signed identity for this endpoint', async () => {
  const pair = await generateKeyPair('RS256');
  const key = async () => pair.publicKey;
  const sign = (overrides: Record<string, unknown>) => new SignJWT({ ...claims, ...overrides })
    .setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime('5m').sign(pair.privateKey);
  const valid = await sign({});
  await verifyMailWorker(valid, key);
  for (const field of Object.keys(claims)) {
    await assert.rejects(verifyMailWorker(await sign({ [field]: 'other' }), key));
  }
  await assert.rejects(verifyMailWorker(await sign({ aud: [claims.aud, 'other'] }), key));
  await assert.rejects(verifyMailWorker(valid, async () => (await generateKeyPair('RS256')).publicKey));
  await assert.rejects(verifyMailWorker(await new SignJWT(claims).setProtectedHeader({alg:'RS256'})
    .setIssuedAt().setExpirationTime(10).sign(pair.privateKey), key));
});

function fixture() {
  const calls: unknown[] = [];
  const job = { id: randomUUID(), claim: randomUUID(), recipient: 'staff@example.test', title: 'Title', resolution: 'Done' };
  async function post(body: unknown, overrides = {}, headers = {}, settings = env) {
    const req = { method: 'POST', url: peer.path, body, headers: {
      host, authorization: 'Bearer worker', 'content-type': 'application/json', ...headers,
    }, ...overrides } as IncomingMessage & { body: unknown };
    let output = '';
    const res = { setHeader() {}, end(value: string) { output = value; } } as unknown as ServerResponse;
    await serveFeedbackDelivery(req, res, settings, () => async (name, params) => {
      calls.push([name, params]);
      if (name === 'eco_claim_dispatch_issue') return { ...job, kind: 'dispatcher', reason: 'receipt' };
      if (name === 'eco_claim_dispatch_mail') return {...job,kind:'dispatch'};
      if (name === 'eco_claim_feedback_mail') return job;
      if (name === 'eco_claim_profile_mail') return {...job,kind:'profile'};
      return job.claim === params.p_claim;
    }, async token => { if (token !== 'worker') throw Error(); });
    return { status: res.statusCode, result: JSON.parse(output) };
  }
  return { post, calls, job };
}

test('browsers, user sessions, preview hosts and supplied recipients cannot reach the service RPCs', async () => {
  const { post, calls } = fixture();
  const input = { action: 'claim' };
  for (const headers of [{ authorization: '' }, { authorization: 'Bearer user' }, { cookie: 'session=signed-in' },
    { origin: env.ECO_ORIGIN }, { 'sec-fetch-site': 'same-origin' }, { host: 'other.example' }]) {
    assert.ok([401, 403].includes((await post(input, {}, headers)).status));
  }
  assert.equal((await post(input, {}, {}, { ...env, VERCEL_ENV:'preview' })).status, 403);
  assert.equal((await post(input, {method: 'GET'})).status, 405);
  assert.equal((await post(input, {url: peer.path + '?id=x'})).status, 403);
  for (const value of [null, 'x'.repeat(513), { ...input, recipient: 'other@example.test' },
    { action: 'finish', id: randomUUID(), claim: randomUUID(), outcome: 'sending' }]) {
    assert.equal((await post(value)).status, 400);
  }
  assert.deepEqual(calls, []);
});

test('only the current claim can be acknowledged, and receipts contain no feedback', async () => {
  const { post, calls, job } = fixture();
  assert.deepEqual(await post(JSON.stringify({action:'claim'})), { status: 200, result: { job } });
  const finish = {action:'finish', id:job.id, claim:job.claim, outcome:'accepted'};
  assert.deepEqual(await post(finish), {status:200,result:{}});
  assert.deepEqual(calls, [['eco_claim_feedback_mail', {}],
    ['eco_finish_feedback_mail', {p_id:job.id,p_claim:job.claim,p_outcome:'accepted'}]]);
  assert.deepEqual(await post({...finish,claim:randomUUID()}), {status:409,result:{}});
});

test('only the upgraded worker receives profile requests and can report bounded observations', async () => {
  const {post,calls}=fixture();
  const headers={'x-eco-notice-version':'2'};
  assert.equal((await post({action:'claim'}, {}, headers)).result.job.kind,'profile');
  const probe={action:'monitor',home:true,session:false,status:'ready'};
  assert.equal((await post(probe)).status,200);
  assert.deepEqual(calls,[['eco_claim_profile_mail',{}],['eco_report_watchdog',{p_availability:'degraded',p_mail:'ready'}]]);
  assert.equal((await post({...probe,status:'healthy'})).status,400);
  assert.equal((await post({...probe,home:'true'})).status,400);
  assert.equal((await post(probe,{}, {authorization:'Bearer other'})).status,401);
  assert.equal(calls.length,2);
});

test('only an alert-capable notice worker claims and acknowledges dispatcher mail', async () => {
  const {post,calls,job}=fixture();
  const headers={'x-eco-notice-version':'2','x-eco-dispatch-alerts':'1'};
  assert.equal((await post({action:'claim'}, {}, headers)).result.job.kind,'dispatch');
  const outcome='accepted';
  assert.equal((await post({action:'finish',id:job.id,claim:job.claim,outcome},{},headers)).status,200);
  assert.deepEqual(calls,[['eco_claim_dispatch_mail',{}],
    ['eco_finish_dispatch_mail',{p_id:job.id,p_claim:job.claim,p_outcome:outcome}]]);
});

test('WhatsApp receipts require the alert channel and carry an independent outcome', async () => {
  const { post, calls, job } = fixture();
  const input = { action:'finish', id:job.id, claim:job.claim, outcome:'accepted', whatsapp:'failed' };
  const headers = {'x-eco-dispatch-alerts':'1','x-eco-dispatch-whatsapp':'1'};
  assert.equal((await post(input)).status,400);
  assert.equal((await post({...input,whatsapp:'retry'}, {},headers)).status,400);
  assert.equal((await post(input,{},headers)).status,200);
  assert.deepEqual(calls,[['eco_finish_dispatch_alert',{p_id:job.id,p_claim:job.claim,p_outcome:'accepted',p_whatsapp:'failed'}]]);
});

test('only a health-capable worker can claim a screen incident without touching the other queues', async () => {
  const { post, calls, job } = fixture();
  const headers = { 'x-eco-dispatch-alerts':'1', 'x-eco-dispatch-whatsapp':'1', 'x-eco-dispatcher-health':'1' };
  assert.equal((await post({action:'claim-health'})).status,400);
  assert.equal((await post({action:'claim-health',phone:'+12025550100'}, {}, headers)).status,400);
  assert.equal((await post({action:'claim-health'}, {}, headers)).status,200);
  const receipt = { action:'finish-health', id:job.id, claim:job.claim, outcome:'accepted', whatsapp:'unconfirmed' };
  assert.equal((await post(receipt)).status,400);
  assert.equal((await post(receipt, {}, headers)).status,200);
  assert.deepEqual(calls,[['eco_claim_dispatch_health',{p_screen_only:true}],
    ['eco_finish_dispatch_health',{p_id:job.id,p_claim:job.claim,p_outcome:'accepted',p_whatsapp:'unconfirmed'}]]);
  assert.equal((await post({action:'claim'}, {}, headers)).result.job.kind,'dispatch');
  assert.deepEqual(calls.slice(2),[['eco_claim_dispatch_health',{p_screen_only:false}],['eco_claim_dispatch_mail',{}]]);
});

test('only a worker that understands receipt alerts can claim them on a wake or scheduled poll', async () => {
  const { post, calls } = fixture();
  const headers = { 'x-eco-dispatch-alerts':'1', 'x-eco-dispatch-whatsapp':'1', 'x-eco-dispatcher-health':'1', 'x-eco-delivery-issues':'1' };
  for (const action of ['claim-health','claim']) {
    assert.equal((await post({action}, {}, headers)).result.job.reason, 'receipt');
    assert.deepEqual(calls.splice(0), [['eco_claim_dispatch_health',{p_screen_only:action==='claim-health'}], ['eco_claim_dispatch_issue',{}]]);
  }
});
