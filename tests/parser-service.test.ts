import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AccessUser } from '../shared/access.ts';
import type { AuthConfig } from '../server/auth/config.ts';
import type { AdministrationGateway } from '../server/admin/handler.ts';
import { ApiError } from '../server/auth/validation.ts';
import { handleParser, type ParserServices, type ParserReceipt } from '../server/parser/handler.ts';
import { createParserProvider, produceSuggestions, validateExtraction } from '../server/parser/provider.ts';
import { fixInput, reportInput, reportQuery } from '../server/parser/validation.ts';
import { applicableSuggestions, emptyParserFields, PARSER_VERSION, type ParserFixInput, type ParserFixResult } from '../shared/parserService.ts';
const config: AuthConfig = { origin: 'https://eco.example.test', supabaseUrl: 'https://example.supabase.co', publishableKey: 'fixture', secretKey: 'fixture', rateLimitSecret: 'fixture-only', secureCookies: true };
const user: AccessUser = { id: '11111111-1111-4111-8111-111111111111', email: 'trader@example.test', displayName: 'Trader', officeId: 'HONG KONG', officeName: 'Hong Kong', isAdmin: false, isManager: false, isSpcTrader: false, isActive: true, activated: true, passwordChangeSuggested: false, revision: 1 };
const input: ParserFixInput = { requestId: '22222222-2222-4222-8222-222222222222', rawText: 'Vessel: ALPHA\nPort: Singapore\nVLSFO 450 MT\nETA: 15 OCT 2026', current: emptyParserFields(), sourceRevision: 'source-v1', parserVersion: PARSER_VERSION, dataMode: 'live' };
const extraction = { fields: { ...emptyParserFields(), vessel: 'ALPHA', portText: 'Singapore', vlsfo: '450' }, evidence: { ...emptyParserFields(), vessel: 'ALPHA', portText: 'Singapore', vlsfo: '450 MT' }, warnings: [] };
function providerReply(suggestions: ParserFixResult['suggestions']) {
  return new Response(JSON.stringify({ status: 'completed', output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ suggestions }) }] },
  ] }));
}
function fixture(actor: AccessUser | null = user) {
  const calls: { name: string; args?: Record<string, unknown> }[] = [], finishes: unknown[] = [];
  let providerCalls = 0;
  let receipt: ParserReceipt = { id: input.requestId, state: 'pending', runProvider: true };
  const gateway: AdministrationGateway = { cookies: [], currentUser: async () => actor, authenticatedRpc: async <T>(name: string, args?: Record<string, unknown>) => { calls.push({ name, args }); return (name === 'eco_begin_parser_ai' ? receipt : { items: [], nextCursor: null, id: input.requestId }) as T; } };
  const services: ParserServices = { provider: () => ({ model: 'fixture-model', extract: async () => { providerCalls++; return extraction; } }), finish: async (actorId, requestId, result, errorCode) => { finishes.push({ actorId, requestId, result, errorCode }); return { id: requestId, state: result ? 'complete' : 'failed', ...(result ? { result } : {}) }; } };
  return { gateway, services, calls, finishes, providerCalls: () => providerCalls, receipt: (value: ParserReceipt) => { receipt = value; } };
}
function request(path = 'fix', body: unknown = input, extra: Record<string, string> = {}) { return new Request(`${config.origin}/api/parser/${path}`, { method: 'POST', headers: { origin: config.origin, 'content-type': 'application/json', 'x-eco-request': '1', ...extra }, body: JSON.stringify(body) }); }
test('parser denies anonymous requests before provider or SQL; reports list is admin-only', async () => {
  const anon = fixture(null); assert.equal((await handleParser(request(), config, anon.gateway, anon.services)).status, 401); assert.equal(anon.calls.length, 0);
  const f = fixture(); assert.equal((await handleParser(new Request(config.origin + '/api/parser/reports?dataMode=live'), config, f.gateway, f.services)).status, 403); assert.equal(f.providerCalls(), 0);
});
test('CSRF, JSON, methods, version, input size and unknown fields fail before receipt/provider', async () => {
  for (const headers of [{origin:'https://evil.test'},{'x-eco-request':'0'},{'sec-fetch-site':'cross-site'},{'content-type':'text/plain'}]) { const f = fixture(); assert.ok([403,415].includes((await handleParser(request('fix', input, headers as Record<string,string>), config, f.gateway, f.services)).status)); assert.equal(f.calls.length, 0); }
  for (const body of [null, [], {...input,actorId:user.id}, {...input,rawText:'界'.repeat(7000)}, {...input,parserVersion:'old'}, {...input,current:{...input.current,price:123}}]) { const f = fixture(); assert.ok([400,409].includes((await handleParser(request('fix', body),config,f.gateway,f.services)).status)); assert.equal(f.providerCalls(),0); }
  const f=fixture(); assert.equal((await handleParser(new Request(config.origin+'/api/parser/fix',{method:'DELETE'}),config,f.gateway,f.services)).status,405);
});
test('explicit splits share AI limits, persist offsets only and reject malformed actions',async()=>{
  const {current,...base}=input;
  const action={...base,action:'split'};
  const f=fixture();
  f.services.provider=()=>createParserProvider({OPENAI_API_KEY:'fixture',OPENAI_PARSER_MODEL:'fixture-model'},async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.equal(body.store,false);
    assert.equal(body.tools,undefined);
    return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"starts":[3]}'}]}]}));
  });
  const res=await handleParser(request('fix',action),config,f.gateway,f.services);
  assert.deepEqual(await res.json(),{requestId:input.requestId,breaks:[input.rawText.indexOf('VLSFO')]});
  assert.equal(f.calls[0].name,'eco_begin_parser_ai');
  assert.equal(f.finishes.length,1);
  for(const extra of [{current},{dataMode:'test'},{starts:[2]}]) assert.equal((await handleParser(request('fix',{...action,...extra}),config,f.gateway,f.services)).status,400);
});
test('missing dedicated key or selected model fails closed without provider request', async () => {
  for (const environment of [{}, {OPENAI_API_KEY:'fixture'}, {OPENAI_PARSER_MODEL:'fixture-model'}]) assert.throws(()=>createParserProvider(environment), /not configured/);
  const f=fixture();f.services.provider=()=>createParserProvider({});assert.equal((await handleParser(request(),config,f.gateway,f.services)).status,503);assert.equal(f.calls.length,1);assert.equal((f.finishes[0] as any).errorCode,'CONFIGURATION_UNAVAILABLE');
});
test('successful extraction uses authenticated actor, server hash and durable completion before response', async () => {
  const f=fixture();f.gateway.cookies.push('eco-auth=fixture; HttpOnly; Secure');const response=await handleParser(request(),config,f.gateway,f.services);assert.equal(response.status,200);const data=await response.json();assert.equal(data.requestId,input.requestId);assert.equal(data.sourceRevision,input.sourceRevision);assert.equal(data.sourceHash,createHash('sha256').update(input.rawText).digest('hex'));assert.equal(f.providerCalls(),1);assert.equal(f.finishes.length,1);assert.equal((f.finishes[0] as any).actorId,user.id);assert.match(response.headers.get('set-cookie')!,/HttpOnly/);assert.match(response.headers.get('cache-control')!,/no-store/);assert.equal((f.calls[0].args?.p_input as any).sourceHash,data.sourceHash);
});
test('pending and terminal receipts never issue a duplicate model call', async () => {
  const result=await produceSuggestions(fixture().services.provider(),fixInput(input));
  for(const receipt of [{id:input.requestId,state:'pending',runProvider:false},{id:input.requestId,state:'failed',runProvider:false},{id:input.requestId,state:'complete',runProvider:false,result}] as ParserReceipt[]){const f=fixture();f.receipt(receipt);f.services.provider=()=>{throw new Error('provider configuration removed');};const response=await handleParser(request(),config,f.gateway,f.services);assert.equal(response.status,receipt.state==='complete'?200:receipt.state==='pending'?409:503);assert.equal(f.providerCalls(),0);assert.equal(f.finishes.length,0);}
});
test('provider errors are bounded and uncertain completion never claims success', async () => {
  const f=fixture();f.services.provider=()=>({model:'fixture',extract:async()=>{throw new Error('secret-sentinel');}});const response=await handleParser(request(),config,f.gateway,f.services);assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/sentinel/);assert.equal((f.finishes[0] as any).errorCode,'PROVIDER_FAILED');
  const uncertain=fixture();uncertain.services.finish=async()=>{throw new Error('private-db-sentinel');};const failed=await handleParser(request(),config,uncertain.gateway,uncertain.services);assert.equal(failed.status,503);assert.equal((await failed.json()).operationState,'pending');
  const quota=fixture();quota.gateway.authenticatedRpc=async()=>{throw new ApiError(429,'Too many requests.');};const limited=await handleParser(request(),config,quota.gateway,quota.services);assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'60');assert.equal(quota.providerCalls(),0);
});
test('provider request is source-only, strict, bounded, no tools and store false', async () => {
  for (const model of ['gpt-6-luna', 'operator-selected-model']) {
    let outbound: any;
    const provider = createParserProvider({ OPENAI_API_KEY: 'synthetic-provider-key', OPENAI_PARSER_MODEL: model }, async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      outbound = JSON.parse(String(options?.body));
      assert.equal(options?.redirect, 'error');
      assert.ok(options?.signal);
      return providerReply([{ field: 'vlsfo', value: '450', evidence: '450 MT' }]);
    });
    assert.equal((await provider.extract(input.rawText)).fields.vlsfo, '450');
    assert.equal(outbound.store, false);
    assert.equal(outbound.model, model);
    assert.equal(outbound.text.format.strict, true);
    assert.equal(outbound.max_output_tokens, 1800);
    assert.deepEqual(outbound.reasoning, model === 'gpt-6-luna' ? { effort: 'low' } : undefined);
    assert.ok(!outbound.text.format.schema.properties.suggestions.items.properties.field.enum.includes('remarks'));
    assert.equal(outbound.tools, undefined);
    assert.equal(outbound.input[0].content[0].text, input.rawText);
    assert.equal(outbound.current, undefined);
    assert.doesNotMatch(JSON.stringify(outbound), /synthetic-provider-key|trader@example/);
  }
});
test('strict output rejects malformed structures, refusals and incomplete replies', async () => {
  assert.throws(() => validateExtraction({ ...extraction, price: 1 }, input.rawText));
  assert.throws(() => validateExtraction({ ...extraction, fields: { ...extraction.fields, vlsfo: 450 } }, input.rawText));
  for(const payload of [{status:'incomplete',output:[]},{status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'secret-sentinel'}]}]},{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'not JSON'}]}]}]){const p=createParserProvider({OPENAI_API_KEY:'fixture',OPENAI_PARSER_MODEL:'fixture'},async()=>new Response(JSON.stringify(payload)));await assert.rejects(p.extract(input.rawText),/unchanged/);}
  const remarks = createParserProvider({ OPENAI_API_KEY: 'fixture', OPENAI_PARSER_MODEL: 'fixture' }, async () =>
    providerReply([{ field: 'remarks', value: 'NOTE', evidence: 'NOTE' }]));
  await assert.rejects(remarks.extract(input.rawText), /unchanged/);
});

test('IMO lookup searches with only the vessel name and requires a source-backed exact match', async () => {
  const name = 'SYNTHETIC SHIP';
  const verifiedImo = '9310226';
  const url = 'https://www.vesselfinder.com/vessels/details/' + verifiedImo;
  const title = name + ', Tanker - IMO ' + verifiedImo;
  const rawText = `Vessel: ${name}\nPORT: SINGAPORE\nVLSFO: 300 MT\nPrivate fixture note`;
  let calls = 0;
  let annotations = [{ type: 'url_citation', title, url }];
  const provider = createParserProvider({ OPENAI_API_KEY: 'fixture', OPENAI_PARSER_MODEL: 'fixture' }, async (_url, options) => {
    const request = JSON.parse(String(options?.body));
    if (!request.tools) return providerReply([{ field:'vessel', value:name, evidence:name }]);
    calls++;
    assert.equal(request.input, name);
    assert.doesNotMatch(JSON.stringify(request), /Private fixture note|SINGAPORE|300 MT/);
    assert.equal(request.store, false);
    return new Response(JSON.stringify({ status:'completed', output: [
      { type:'web_search_call', status:'completed', action:{ sources:[] } },
      { type:'message', content:[{ type:'output_text', text:verifiedImo, annotations }] },
    ] }));
  });
  const fix = fixInput({ ...input, rawText });
  const live = await produceSuggestions(provider, fix);
  assert.deepEqual(live.suggestions.find(item => item.field === 'imo'),
    {field:'imo', value:verifiedImo, vessel:name, evidence:title, sourceUrl:url});
  const testResult = await produceSuggestions(provider, { ...fix, dataMode:'test' });
  assert.equal(testResult.suggestions.some(item => item.field === 'imo'), false);
  await produceSuggestions(provider, { ...fix, current:{...fix.current, imo:'9876543'} });
  assert.equal(calls, 1);
  const atlas = 'https://atlas.flexport.com/vessel/imo%3A' + verifiedImo + '/name%3Asample';
  annotations = [{type:'url_citation', title:'Vessel: ' + name + ' (IMO ' + verifiedImo + '), Container Ship', url:atlas}];
  assert.equal((await provider.lookupImo!(name))?.sourceUrl, atlas);
  annotations = [{type:'url_citation', title:name + ' | Container Ship', url:atlas}];
  assert.equal((await provider.lookupImo!(name))?.sourceUrl, atlas);
  annotations = [{type:'url_citation', title, url}];
  for (const entries of [
    [{type:'url_citation', title:name + ' II, IMO ' + verifiedImo, url}],
    [{type:'url_citation', title, url:'https://vesselfinder.com.example.test/vessel'}],
    [...annotations, {type:'url_citation', title:name + ', Tanker - IMO 9876543', url}],
  ]) {
    annotations = entries;
    assert.equal(await provider.lookupImo!(name), null);
  }
});

test('AI FIX keeps supported fields and returns exact quotes even when another field needs review', async () => {
  const rawText = 'NAME (IMO NO.): SAMPLE HORIZON IMO: 9319466\nBUNKER PORT: SINGAPORE\nETA SINGAPORE: 16TH NOV–31ST NOV\nLSFO:950MT–1000MT\nLSMGO:20MT\nMGO – DMA (ISO 8217: 2010 STANDARD).';
  const f = fixture();
  f.services.provider = () => createParserProvider({ OPENAI_API_KEY: 'fixture', OPENAI_PARSER_MODEL: 'fixture' }, async () => providerReply([
    { field: 'vessel', value: 'SAMPLE HORIZON', evidence: 'Sample Horizon' },
    { field: 'imo', value: '1234567', evidence: '9319466' },
    { field: 'portText', value: 'OTHER PORT', evidence: 'Singapore' },
    { field: 'eta', value: '16 NOV', evidence: '16TH NOV' },
    { field: 'vlsfo', value: '950-1000', evidence: 'LSFO: 950 MT - 1000 MT' },
    { field: 'lsmgo', value: '20', evidence: 'LSMGO: 20 MT' },
  ]));
  const result = await handleParser(request('fix', { ...input, rawText }), config, f.gateway, f.services);
  assert.equal(result.status, 200);
  const data: ParserFixResult = await result.json();
  assert.deepEqual(data.suggestions, [
    { field: 'vessel', value: 'SAMPLE HORIZON', evidence: 'SAMPLE HORIZON' },
    { field: 'vlsfo', value: '950-1000', evidence: 'LSFO:950MT–1000MT' },
    { field: 'lsmgo', value: '20', evidence: 'LSMGO:20MT' },
  ]);
  assert.ok(data.warnings.some(warning => warning.includes('31 NOV')));
  assert.ok(data.warnings.includes('AI left uncertain fields for review.'));
  assert.deepEqual((f.finishes[0] as { result: ParserFixResult }).result, data);
});

test('AI FIX corrects quoted Singapore typos without assuming a missing port', async () => {
  for (const [portText, quote, expected] of [
    ['SINGAPROE', 'SINGAPROE', 'Singapore'], ['Singapore', 'SINGAPO', 'Singapore'],
    ['Singapore', 'SINGAPORT', ''], ['Singapore', 'BUSAN', ''], ['Singapore', '', ''],
  ]) {
    const fields = { ...emptyParserFields(), portText };
    const evidence = { ...emptyParserFields(), portText: quote };
    const provider = { model: 'fixture', extract: async () => ({ fields, evidence, warnings: [] }) };
    const result = await produceSuggestions(provider, fixInput({ ...input, rawText: 'ETA ' + quote + ' ETA 18-29 DEC' }));
    assert.deepEqual(result.suggestions, expected ? [{ field: 'portText', value: expected, evidence: quote }] : []);
  }
});

test('AI FIX checks source date and quantity meaning as well as quote presence', async () => {
  const rawText = 'Vessel: ALPHA\nETA: 16TH–20TH NOV 2026\nVLSFO: 450-500 MT';
  const evidence = { ...emptyParserFields(), eta: '16TH - 20TH NOV 2026', vlsfo: '450-500 MT' };
  const fields = { ...emptyParserFields(), eta: '16-20 Nov 2026', vlsfo: '-450' };
  const provider = { model: 'fixture', extract: async () => ({ fields, evidence, warnings: [] }) };
  const whole = await produceSuggestions(provider, fixInput({ ...input, rawText }));
  assert.deepEqual(whole.suggestions.map(({ field }) => field), ['eta']);
  assert.equal(whole.suggestions[0].evidence, '16TH–20TH NOV 2026');
  const altered = await produceSuggestions({ ...provider, extract: async () => ({ fields: { ...fields, eta: '16 NOV 2026', vlsfo: '500' }, evidence, warnings: [] }) }, fixInput({ ...input, rawText }));
  assert.deepEqual(altered.suggestions, []);
});
test('manual fields, changed values and changed source revision cannot be applied', async () => {
  const result=await produceSuggestions(fixture().services.provider(),fixInput(input));
  assert.equal(applicableSuggestions(result,'new-revision',input.current,input.current,new Set()).length,0);
  assert.ok(!applicableSuggestions(result,input.sourceRevision,input.current,input.current,new Set(['vessel'])).some(item=>item.field==='vessel'));
  assert.ok(!applicableSuggestions(result,input.sourceRevision,input.current,{...input.current,vessel:'MANUAL'},new Set()).some(item=>item.field==='vessel'));
  assert.ok(applicableSuggestions(result,input.sourceRevision,input.current,input.current,new Set()).some(item=>item.field==='vessel'));
  const legacy = { ...result, suggestions: [...result.suggestions, { field: 'remarks', value: 'NOTE', evidence: 'NOTE' } as const] };
  assert.deepEqual(applicableSuggestions(legacy,input.sourceRevision,input.current,input.current,new Set()), result.suggestions);
});

test('AI FIX can recover a supported ETA below its label while ignoring an offered remark', async () => {
  const rawText = 'Sent: 30 NOV 2026 07:00\nVessel: ALPHA\nETA\n18 - 22 NOV 2026 AGW\nVLSFO: 450 MT\nRemarks: KEEP THE SOURCE NOTE';
  const fields = { ...emptyParserFields(), eta: '18 - 22 NOV 2026', remarks: 'KEEP THE SOURCE NOTE' };
  const evidence = { ...emptyParserFields(), eta: '18 - 22 NOV 2026 AGW', remarks: 'KEEP THE SOURCE NOTE' };
  const result = await produceSuggestions({ model: 'fixture', extract: async () => ({ fields, evidence, warnings: [] }) }, fixInput({ ...input, rawText }));
  assert.deepEqual(result.suggestions, [{ field: 'eta', value: '18 - 22 nov 2026', evidence: '18 - 22 NOV 2026 AGW' }]);
});
test('AI FIX cannot substitute a viscosity or sailing date for the ordered amount and arrival', async () => {
  const rawText = 'Vessel: ALPHA\nETA: 22 OCT\nETB:\nETS: 23 OCT\nHSFO380cst 650mt\nLSMGO 45mt';
  const evidence = { ...emptyParserFields(), hsfo: 'HSFO380cst 650mt', lsmgo: 'LSMGO 45mt' };
  const suggest = (eta: string, hsfo: string) => produceSuggestions({
    model: 'fixture', extract: async () => ({
      fields: { ...emptyParserFields(), eta, hsfo, lsmgo: '45' }, evidence: { ...evidence, eta }, warnings: [],
    }),
  }, fixInput({ ...input, rawText }));
  assert.deepEqual((await suggest('23 OCT', '380')).suggestions.map(item => item.field), ['lsmgo']);
  assert.deepEqual((await suggest('22 OCT', '650')).suggestions.map(item => item.value), ['22 oct', '650', '45']);
});
test('test generation and report lineage are explicit and keyset cursors reject malformed boundaries',()=>{
  assert.throws(()=>fixInput({...input,dataMode:'test'}));assert.throws(()=>fixInput({...input,generation:user.id}));assert.equal(fixInput({...input,dataMode:'test',generation:user.id}).generation,user.id);
  const {current,...common}=input;const report={...common,parsed:current,corrected:extraction.fields,notes:'Correction'};assert.equal(reportInput(report).rawText,input.rawText);assert.throws(()=>reportInput({...report,createdBy:user.id}));assert.throws(()=>reportInput({...report,notes:'x'.repeat(2001)}));
  assert.equal(reportQuery(new URL(config.origin+'/?dataMode=live&cursor='+encodeURIComponent('2026-10-15T08:30:00.123Z|'+user.id))).cursor,'2026-10-15T08:30:00.123Z|'+user.id);assert.doesNotThrow(()=>reportQuery(new URL(config.origin+'/?dataMode=live&cursor='+encodeURIComponent('2026-10-15 08:30:00.123+00|'+user.id))));for(const query of ['dataMode=test','dataMode=live&limit=51','dataMode=live&cursor=bad','dataMode=live&dataMode=test'])assert.throws(()=>reportQuery(new URL(config.origin+'/?'+query)));
});
test('shared parser discards invalid calendar dates and AI-normalized non-MT quantities', async () => {
  for (const [rawText, field, value, quote] of [['Vessel: ALPHA\nETA: 31 April 2026','eta','31 April 2026','31 April 2026'],['Vessel: ALPHA\nVLSFO 450 KG','vlsfo','450','450 KG']] as const) {
    const provider={model:'fixture',extract:async()=>({fields:{...emptyParserFields(),[field]:value},evidence:{...emptyParserFields(),[field]:quote},warnings:[]})};
    const result=await produceSuggestions(provider,fixInput({...input,rawText}));
    assert.ok(!result.suggestions.some(item=>item.field===field),field);
  }
});


test('AI normalization retains RMK and viscosity source cautions even when it omits those remarks', async () => {
  const rawText = input.rawText + '\nRemarks: No RMK required; check 120 CST / 180 CST';
  const provider = { model: 'fixture', extract: async () => extraction };
  const result = await produceSuggestions(provider, fixInput({ ...input, rawText }));
  assert.ok(result.suggestions.some(item => item.field === 'vlsfo' && item.value === '450'));
  assert.ok(result.warnings.some(warning => /^WARNING: 120 \/ 180 \/ RMK spotted/.test(warning)));
});

test('AI cannot remove CBM warnings or reintroduce compact or split-line non-MT quantities', async () => {
  for (const product of ['VLSFO 450CBM', 'VLSFO 450\nCBM', 'VLSFO 450\nUnit: CBM']) {
    const rawText = input.rawText.replace('VLSFO 450 MT', product);
    const provider = { model: 'fixture', extract: async () => ({ ...extraction, evidence: { ...extraction.evidence, vlsfo: '450' } }) };
    const result = await produceSuggestions(provider, fixInput({ ...input, rawText }));
    assert.ok(!result.suggestions.some(item => item.field === 'vlsfo'), product);
    const warnings = result.warnings.filter(warning => /CBM|non-MT quantity unit/.test(warning));
    assert.equal(warnings.length, 1, product);
    assert.match(warnings[0], /^WARNING: CBM spotted\..*non-MT quantity unit/, product);
  }
});

test('live directory checks are bounded, authenticated and independent of AI quota', async () => {
  const f = fixture(), ask = (body: unknown, actor = f) => handleParser(request('vessels', body),config,actor.gateway,actor.services);
  const valid = {dataMode:'live',names:['SHIP ONE','SHIP ONE','SHIP TWO']};
  assert.equal((await ask(valid,fixture(null))).status,401);
  for (const bad of [{...valid,dataMode:'test'}, {...valid,names:['']}, {...valid,other:true}, {...valid,names:Array(61).fill('SHIP ONE')}]) {
    assert.equal((await ask(bad)).status,400);
  }
  assert.equal((await ask(valid)).status,200);
  assert.deepEqual(f.calls,[{name:'eco_lookup_vessels',args:{p_names:['SHIP ONE','SHIP TWO']}}]);
  assert.equal(f.providerCalls(),0);
});

test('a live vessel-only miss uses a single direct source search with no extraction', async () => {
  const calls: string[]=[];
  const provider = {model:'fixture', extract: async () => {calls.push('extract');return extraction;},
    lookupImo: async (name:string) => {calls.push(name); return {value:'9310226',sourceUrl:'https://www.vesselfinder.com/vessels/details/9310226',evidence:'Source'};}};
  const bare = fixInput({...input,rawText:'Vessel: ALPHA',current:{...emptyParserFields(),vessel:'ALPHA'}});
  const result=await produceSuggestions(provider,bare);
  assert.deepEqual(calls,['ALPHA']);
  assert.equal(result.suggestions[0].vessel,'ALPHA');
  await produceSuggestions(provider,{...bare,dataMode:'test'});
  assert.deepEqual(calls,['ALPHA','extract']);
});

test('search throttling is retryable rather than a remembered negative match', async () => {
  const f=fixture();
  f.services.provider=()=>createParserProvider({OPENAI_API_KEY:'fixture',OPENAI_PARSER_MODEL:'fixture'},
    async ()=>new Response('',{status:429}));
  const result=await handleParser(request('fix',{...input,rawText:'Vessel: ALPHA',current:{...emptyParserFields(),vessel:'ALPHA'}}),config,f.gateway,f.services);
  assert.equal(result.status,429);
  assert.equal(result.headers.get('retry-after'),'60');
  assert.equal(f.finishes.length,1);
});
