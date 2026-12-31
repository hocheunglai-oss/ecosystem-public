import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { handleWhatsAppDispatch } from '../server/whatsapp-dispatch/handler.ts';
import { ApiError } from '../server/auth/validation.ts';

const config = {
  origin: 'https://eco.fcuno.com', supabaseUrl: 'https://example.test', publishableKey: 'fixture',
  secretKey: 'fixture', rateLimitSecret: 'synthetic-only', secureCookies: true,
};
const host = 'eco.fcuno.com';
const url = 'https://' + host + '/api/enquiries/dispatcher';
const code = 'a'.repeat(43);
const job = {
  id: '90000000-0000-4000-8000-000000000001', claimToken: '90000000-0000-4000-8000-000000000002',
  groupName: 'Synthetic Pilot', reference: 'ECO-00000001', vessel: 'SYNTHETIC TRADER', imo: '9319466',
  eta: '20 OCT 2026', products: [{ grade: 'VLSFO', quantityText: '500-600' }],
  rmk: false, viscosity: ['120cst max'], specialTerms: ['COQ REQUIRED', 'PRIVATE NOTE'], formattedText: 'PRIVATE FORMAT', buyer: 'PRIVATE BUYER', rawText: 'PRIVATE SOURCE',
};
function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, { method: 'POST', headers: { host, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
function gateway(result: unknown = { routes: [] }) {
  const calls: { name: string; args: unknown }[] = [];
  return { calls, cookies: [], async authenticatedRpc<T>(name: string, args?: unknown): Promise<T> {
    calls.push({ name, args });
    if (result instanceof ApiError) throw result;
    return result as T;
  } };
}

test('route access uses the user session and connecting requires a live same-origin request', async () => {
  const account = gateway();
  const noWorker = async () => { throw new Error('Worker request not expected.'); };
  const response = await handleWhatsAppDispatch(new Request(url), config, account, noWorker);
  assert.deepEqual(await response.json(), { routes: [] });
  assert.equal(account.calls[0].name, 'eco_whatsapp_route');
  for (const headers of [
    { origin: 'https://other.example.test', 'x-eco-request': '1', 'x-eco-data-mode': 'live' },
    { origin: config.origin, 'x-eco-request': '1', 'x-eco-data-mode': 'test' },
    { host: 'preview.vercel.app', origin: config.origin, 'x-eco-request': '1', 'x-eco-data-mode': 'live' },
  ]) {
    const denied = await handleWhatsAppDispatch(post({ action: 'connect' }, headers), config, account, noWorker);
    assert.equal(denied.status, 403);
  }
  const live = { origin: config.origin, 'x-eco-request': '1', 'x-eco-data-mode': 'live' };
  const connected = await handleWhatsAppDispatch(post({ action: 'connect' }, live), config, account, noWorker);
  const { token } = await connected.json();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(account.calls[1], { name: 'eco_connect_whatsapp_dispatcher', args: { p_token_hash: createHash('sha256').update(token).digest('hex') } });
  assert.equal((await handleWhatsAppDispatch(post({ action: 'connect' }, live), config, gateway(new ApiError(403, 'Access denied.')), noWorker)).status, 403);
});

test('fuel specifications stay on their own quantity lines in original and amended messages', async () => {
  const previous = { ...job, viscosity: [], specialTerms: [],
    products: [{ grade: 'HSFO', quantityText: '180' }, { grade: 'LSMGO', quantityText: '40-60' }] };
  const current = { ...previous, specialTerms: ['RMK500', 'MGO S0.5% MAX', 'PRIVATE NOTE', 'COQ REQUIRED'] };
  const claim = async (value: object) => {
    const response = await handleWhatsAppDispatch(post({ action: 'claim' }, { authorization: 'Bearer ' + code }),
      config, gateway(), async () => ({ job: value }));
    assert.equal(response.status, 200);
    return (await response.json()).job.message;
  };
  assert.equal(await claim(current), 'SYNTHETIC TRADER (9319466) / SG 20 OCT / *RMK500 180 MT* / MGO S0.5% MAX 40-60 MT / *COQ REQUIRED*');
  assert.equal(await claim({ ...current, event: 'amend', previous, specialTerms: current.specialTerms.slice(0, 2) }),
    '*AMENDED (HSFO SPECIFICATION, LSMGO SPECIFICATION)*\nSYNTHETIC TRADER (9319466) / SG 20 OCT / *RMK500* 180 MT / *MGO S0.5% MAX* 40-60 MT');
  assert.match(await claim({ ...previous, rmk: true }), /\*RMK 180 MT\* \/ LSMGO 40-60 MT$/);
});

test('each amendment describes changes against the last delivered version only', async () => {
  const first = { ...job, products: [{ grade: 'LSMGO', quantityText: '210-260' }], viscosity: [], specialTerms: [] };
  const second = { ...first, products: [{ grade: 'VLSFO', quantityText: '490' }, ...first.products] };
  const third = { ...second, products: second.products.slice(0, 1) };
  async function amend(previous: typeof first, current: typeof first) {
    const response = await handleWhatsAppDispatch(post({ action: 'claim' }, { authorization: 'Bearer ' + code }),
      config, gateway(), async () => ({ job: { ...current, event: 'amend', previous } }));
    assert.equal(response.status, 200);
    return (await response.json()).job.message;
  }
  assert.equal(await amend(first, second), '*AMENDED (ADDITIONAL GRADE)*\nSYNTHETIC TRADER (9319466) / SG 20 OCT / *VLSFO 490 MT* / LSMGO 210-260 MT');
  assert.equal(await amend(second, third), '*AMENDED (LSMGO CANCELLED)*\nSYNTHETIC TRADER (9319466) / SG 20 OCT / VLSFO 490 MT');
});

test('transport checks have fixed text and cannot target normal groups', async () => {
  const auth = { authorization: 'Bearer ' + code };
  const probe = { ...job, event: 'diagnostic', ordinal: 2, groupName: 'Synthetic TEST Group', message: 'PRIVATE' };
  const claim = (value: object) => handleWhatsAppDispatch(post({ action: 'claim' }, auth), config, gateway(), async () => ({ job: value }));
  const result = await claim(probe);
  assert.equal((await result.json()).job.message, 'TEST NO ACTION REQUIRED\nECO DISPATCHER 2 · 90000000');
  for (const invalid of [{ ordinal: 0 }, { ordinal: 6 }, { groupName: 'Latest' }, { groupName: 'Trading' }]) {
    assert.equal((await (await claim({ ...probe, ...invalid })).json()).job, null);
  }
  const denied = await handleWhatsAppDispatch(post({ action: 'diagnostic' }, auth), config, gateway(), async () => assert.fail());
  assert.equal(denied.status, 400);
});

test('device claims project verified fields only and stop incomplete jobs before WhatsApp', async () => {
  const account = gateway();
  const auth = { authorization: 'Bearer ' + code };
  const result = await handleWhatsAppDispatch(post({ action: 'claim' }, auth), config, account, async args => {
    assert.deepEqual(args, { p_token_hash: createHash('sha256').update(code).digest('hex'), p_action: 'claim' });
    return { job };
  });
  assert.equal(result.status, 200);
  const { job: delivery } = await result.json();
  assert.deepEqual(Object.keys(delivery), ['id', 'claimToken', 'groupName', 'message']);
  assert.equal(delivery.message, 'SYNTHETIC TRADER (9319466) / SG 20 OCT / VLSFO *120CST MAX* 500-600 MT / *COQ REQUIRED*');
  assert.doesNotMatch(delivery.message, /ECO-\d|0\.5%/);
  assert.doesNotMatch(delivery.message, /PRIVATE/);
  assert.equal(account.calls.length, 0);
  const bundle = { ...job, event: 'created', items: [job, { ...job, vessel: 'SECOND SHIP' }] };
  const together = await handleWhatsAppDispatch(post({ action: 'claim' }, auth), config, account, async () => ({ job: bundle }));
  assert.equal((await together.json()).job.message, delivery.message + '\n\n' + delivery.message.replace('SYNTHETIC TRADER', 'SECOND SHIP'));
  const attempts: string[] = [];
  const blocked = await handleWhatsAppDispatch(post({ action: 'claim' }, auth), config, account, async args => {
    attempts.push(args.p_action);
    return { job: { ...bundle, items: [job, { ...job, imo: '' }] } };
  });
  assert.deepEqual(await blocked.json(), { job: null });
  assert.deepEqual(attempts, ['claim', 'failed-before-send']);
  for (const invalid of [{ eta: '10/11' }, { imo: '' }, { vessel: ' ' }, { products: [] }]) {
    const actions: string[] = [];
    const held = await handleWhatsAppDispatch(post({ action: 'claim' }, auth), config, account, async args => {
      actions.push(args.p_action);
      return args.p_action === 'claim' ? { job: { ...job, ...invalid } } : { accepted: true };
    });
    assert.deepEqual(actions, ['claim', 'failed-before-send']);
    assert.deepEqual(await held.json(), { job: null });
  }
});

test('only explicit reoffers get a heading, even when new singles or batches match a cancellation', async () => {
  async function message(data: object) {
    const response = await handleWhatsAppDispatch(post({action:'claim'}, { authorization: 'Bearer ' + code }),
      config, gateway(), async () => ({job: data}));
    return (await response.json()).job?.message;
  }
  const reissued = {...job, event:'created', reissue:job.reference};
  const original = await message(job);
  assert.equal(await message(reissued), original);
  const items = [job, { ...job, vessel: 'SECOND SHIP' }];
  assert.equal(await message({ ...reissued, items }), original + '\n\n' + original.replace('SYNTHETIC TRADER', 'SECOND SHIP'));
  assert.equal(await message({ ...job, event: 'reoffer' }), '*REOFFER*\n' + original);
  assert.equal(await message({...reissued,reissue:'other'}),undefined);
});

test('a paused dispatcher sees the pause without receiving a job', async () => {
  const response = await handleWhatsAppDispatch(post({action:'claim'}, { authorization: 'Bearer ' + code }),
    config, gateway(), async () => ({job:null, paused:true}));
  assert.deepEqual(await response.json(), { job:null, paused:true });
});

test('only a paired dispatcher can request its own disconnect without extra fields', async () => {
  const auth = { authorization: 'Bearer ' + code };
  const account = gateway();
  const denied = async () => assert.fail('Unexpected device operation');
  assert.equal((await handleWhatsAppDispatch(post({ action: 'disconnect' }), config, account, denied)).status, 401);
  assert.equal((await handleWhatsAppDispatch(post({ action: 'disconnect', centre: 'singapore' }, auth), config, account, denied)).status, 400);
  for (const accepted of [true, false]) {
    const reply = await handleWhatsAppDispatch(post({ action: 'disconnect' }, auth), config, account, async args => {
      assert.deepEqual(args, { p_token_hash: createHash('sha256').update(code).digest('hex'), p_action: 'disconnect' });
      return { accepted };
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { accepted });
  }
  assert.equal(account.calls.length, 0);
});

test('screen reports require the paired credential and cannot include content or claim work', async () => {
  const calls: unknown[] = [];
  const run = async (args:unknown) => { calls.push(args); return {accepted:true}; };
  const headers = { authorization:'Bearer '+code };
  assert.equal((await handleWhatsAppDispatch(post({action:'blocked'}),config,gateway(),run)).status,401);
  assert.equal((await handleWhatsAppDispatch(post({action:'blocked',phone:'other'},headers),config,gateway(),run)).status,400);
  assert.equal((await handleWhatsAppDispatch(post({action:'blocked'},headers),config,gateway(),run)).status,200);
  assert.deepEqual(calls,[{p_action:'blocked',p_token_hash:createHash('sha256').update(code).digest('hex')}]);
});

test('a production wake sends only a scoped identity to the fixed worker', async () => {
  const { wakeDispatchWorker } = await import('../server/whatsapp-dispatch/node.ts');
  const { ecoConnections: p } = await import('../config/ecoConnections.ts');
  const env={VERCEL_ENV:'production',VERCEL_PROJECT_ID:p.vercel.projectId,VERCEL_ORG_ID:p.vercel.teamId,ECO_ORIGIN:p.productionOrigin};
  const token = async (options?:{audience?:string}) => {assert.equal(options?.audience,p.feedbackDelivery.wakeUrl);return 'synthetic';};
  let attempts=0;
  const send:typeof fetch=async(url,init)=>{
    assert.equal(url,p.feedbackDelivery.wakeUrl);
    assert.equal(init?.redirect,'error');
    assert.equal(init?.body,undefined);
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic');
    attempts++;
    return new Response(null,{status:204});
  };
  await wakeDispatchWorker({...env,VERCEL_ENV:'preview'}, token, send);
  await wakeDispatchWorker(env,token,send);
  assert.equal(attempts,1);
});

test('only an idle device gets the rotation hint and only hashes reach the service', async () => {
  const headers = { authorization: 'Bearer ' + code };
  const account = gateway();
  const call = (body: object, result: object) => handleWhatsAppDispatch(post(body, headers), config, account, async () => result);
  assert.deepEqual(await (await call({ action: 'claim' }, { job: null, renew: true })).json(), { job: null, renew: true });
  assert.deepEqual(await (await call({ action: 'claim' }, { job: null, renew: true, paused: true })).json(), { job: null, paused: true });
  assert.equal((await (await call({ action: 'claim' }, { job, renew: true })).json()).renew, undefined);
  const nextCode = 'b'.repeat(43);
  const body = { action: 'renew', nextCode };
  const fail = async () => { throw Error('Unexpected operation'); };
  assert.equal((await handleWhatsAppDispatch(post(body), config, account, fail)).status, 401);
  for (const invalid of [{ action: 'renew' }, { ...body, nextCode: code }, { ...body, nextCode: 'short' }, { ...body, id: job.id }]) {
    assert.equal((await handleWhatsAppDispatch(post(invalid, headers), config, account, fail)).status, 400);
  }
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const result = await handleWhatsAppDispatch(post(body, headers), config, account, async args => {
    assert.deepEqual(args, { p_action: 'renew', p_token_hash: digest(code), p_next_hash: digest(nextCode) });
    return { renewed: true, nextCode };
  });
  assert.deepEqual(await result.json(), { renewed: true });
  assert.equal((await call(body, {})).status, 503);
});

test('an interrupted rotation resumes with the saved proposal before any new claim', async () => {
  const script = await readFile(new URL('../tools/eco-whatsapp-dispatcher/background.js', import.meta.url), 'utf8');
  const local = { token: code, nextToken: null as string | null };
  const area = (data: object) => ({
    async setAccessLevel() {}, async get() { return { ...data }; },
    async set(values: object) { Object.assign(data, values); },
  });
  const calls: string[] = [];
  let proposal = '';
  function restart() {
    let poll!: () => Promise<{ ok: boolean; idle?: boolean }>;
    const onMessage = { addListener(listener: Function) {
      poll = () => new Promise(resolve => listener({ type: 'poll' },
        { url: 'https://web.whatsapp.com/', frameId: 0, tab: { id: 1 } }, resolve));
    } };
    const event = { addListener() {} };
    const chrome = {
      runtime: { onMessage, getURL: () => 'chrome-extension://fixture/connect.html' },
      tabs: { onUpdated: event, onRemoved: event, async query() { return [{ id: 1 }]; } },
      storage: { local: area(local), session: area({}) }, action: { async setBadgeText() {} },
    };
    async function fetch(_url: string, options: { body: string; headers: { Authorization: string } }) {
      const { action, nextCode } = JSON.parse(options.body);
      calls.push(action);
      assert.equal(options.headers.Authorization, 'Bearer ' + local.token);
      if (action === 'claim') return Response.json({ job: null, renew: !proposal });
      assert.equal(nextCode, local.nextToken);
      assert.match(nextCode, /^[A-Za-z0-9_-]{43}$/);
      if (!proposal) {
        proposal = nextCode;
        throw Error('Lost response after commit');
      }
      assert.equal(nextCode, proposal);
      return Response.json({ renewed: true });
    }
    runInNewContext(script, { chrome, fetch, AbortSignal, URL, crypto, btoa, clearTimeout, setTimeout });
    return poll();
  }
  assert.equal((await restart()).ok, false);
  assert.equal(local.token, code);
  assert.ok(proposal && proposal !== code);
  assert.equal(local.nextToken, proposal);
  assert.equal(JSON.stringify(await restart()), JSON.stringify({ ok: true, idle: true }));
  assert.equal(local.token, proposal);
  assert.equal(local.nextToken, null);
  assert.deepEqual(calls, ['claim', 'renew', 'renew', 'claim']);
});

test('watch and duplicate require an exact authenticated job and accept no destination or message', async () => {
  for (const action of ['watch','duplicate']) {
    const input = { action, id:job.id, claimToken:job.claimToken };
    const headers = { authorization:'Bearer '+code };
    const calls:unknown[] = [];
    const run = async (args:unknown) => { calls.push(args); return {accepted:true}; };
    assert.equal((await handleWhatsAppDispatch(post(input),config,gateway(),run)).status,401);
    for (const extra of [{claimToken:undefined},{groupName:job.groupName},{message:'duplicate'}]) {
      assert.equal((await handleWhatsAppDispatch(post({...input,...extra},headers),config,gateway(),run)).status,400);
    }
    assert.equal((await handleWhatsAppDispatch(post(input,headers),config,gateway(),run)).status,200);
    assert.deepEqual(calls,[{p_action:action,p_token_hash:createHash('sha256').update(code).digest('hex'),p_enquiry:job.id,p_claim:job.claimToken}]);
  }
});
