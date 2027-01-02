import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import type {IncomingMessage} from 'node:http';
import type {AccessUser} from '../shared/access.ts';
import type {AdministrationGateway} from '../server/admin/handler.ts';
import type {AuthConfig} from '../server/auth/config.ts';
import {handleCommercialEnquiries} from '../server/commercial-enquiries/handler.ts';
import {commercialMutation,commercialQuery,emailBatchWrite} from '../server/commercial-enquiries/validation.ts';
import {commercialNodeRequest} from '../server/commercial-enquiries/node.ts';
import {ApiError} from '../server/auth/validation.ts';
import {enquirySourceWarnings, incompleteYearWarning} from '../src/lib/parser.ts';
const origin='https://eco.example.test',url=origin+'/api/enquiries/records',config={origin,deploymentOrigin:'https://staged.example.test'} as AuthConfig;
const user:AccessUser={id:randomUUID(),email:'synthetic@example.test',displayName:'Synthetic',officeId:'CREDIT',officeName:'Credit',isActive:true,activated:true,isAdmin:false,isSpcTrader:false,isManager:false,passwordChangeSuggested:false,revision:1};
const payload=()=>({dataMode:'live',requestId:randomUUID(),id:randomUUID(),expectedRevision:0,action:'confirm',source:{rawText:'SYNTHETIC PORT SINGAPORE',parsed:null,parserVersion:null,inboxId:null},reviewed:{vessel:'SYNTHETIC',imo:'9876543',eta:'20 OCT',portId:'port-singapore',buyerText:null,buyerId:null,products:[{grade:'VLSFO',quantityText:'100-200'}],remarks:'',rmk:false,viscosity:[],formattedText:'SYNTHETIC',warnings:[]}});
function fixture(actor:AccessUser|null=user){const calls:unknown[]=[];const gateway:AdministrationGateway={cookies:[],currentUser:async()=>actor,authenticatedRpc:async<T>(name:string,args?:Record<string,unknown>)=>{calls.push({name,args});
 if (name==='eco_enquiry_vessel_history') return {
   peers:[{exact:false,trader:'PARTIAL'},{exact:true,trader:'FIRST'},{exact:true,trader:'SECOND'}],
   stems:[{date:'2026-04-17',suppliers:['A','B'],nameOnly:true,price:'PRIVATE'}],
   losses:[{date:'2025-12-15',reason:'MINIMUM MARGIN',notes:'PRIVATE'}]
 } as T;
 return {items:[],nextCursor:null} as T;}};return {calls,gateway};}
const get=(suffix='',headers:Record<string,string>={})=>new Request(url+suffix,{headers:{'X-Eco-Data-Mode':'live',...headers}});
const post=(body:unknown,headers:Record<string,string>={})=>new Request(url,{method:'POST',headers:{origin,'Content-Type':'application/json','X-Eco-Request':'1','X-Eco-Data-Mode':'live',...headers},body:JSON.stringify(body)});
test('split is a scoped, validated LIVE draft operation and never a send',async()=>{
  const f=fixture();
  const input={id:randomUUID(),requestId:randomUUID(),action:'split',expectedRevision:1,splitRequestId:null,dataMode:'live',parts:['First','Second']};
  for(const change of [{dataMode:'test'},{ownerId:user.id},{parts:[' ']},{parts:['a','']},{parts:[]},{parts:Array(61).fill('b')},{expectedRevision:0}])
    assert.equal((await handleCommercialEnquiries(post({...input,...change}),config,f.gateway)).status,400);
  assert.equal(f.calls.length,0);
  assert.equal((await handleCommercialEnquiries(post(input),config,f.gateway)).status,200);
  assert.match(JSON.stringify(f.calls),/eco_split_enquiry/);
});
test('only new Singapore confirmations accept a single known destination per send',async()=>{
  const f=fixture();
  const input={...payload(),spcDestination:'msc'};
  assert.equal((await handleCommercialEnquiries(post(input),config,f.gateway)).status,200);
  assert.deepEqual(f.calls,[{name:'eco_mutate_commercial_enquiry',args:{p_input:input}}]);
  for(const change of [{action:'save'},{action:'amend'},{action:'reoffer'},{spcDestination:'arbitrary'},
    {spcDestination:null},{reviewed:{...input.reviewed,portId:null}},{groupName:'arbitrary'}]){
    assert.throws(()=>commercialMutation({...input,...change}),ApiError);
  }
  const batchId=randomUUID();
  const items=[input,{...payload(),spcDestination:'private'}].map(v=>({...v,source:{...v.source,inboxId:randomUUID()}}));
  const batch={batchId,items,dataMode:'live',action:'confirm-batch',requestId:randomUUID()};
  assert.throws(()=>emailBatchWrite(batch,batchId),ApiError);
  items[0].spcDestination='private';
  assert.deepEqual(emailBatchWrite(batch,batchId).items,items);
});
test('vessel lookup uses a scoped read and rejects extra identity, invalid data and unauthenticated requestss',async()=>{
 const f=fixture();
 const input={dataMode:'live',action:'vessel-history',imo:'9876543',vessel:'TEST',products:[{grade:'VLSFO',quantityText:'100 – 200'}]};
 const response=await handleCommercialEnquiries(post(input),config,f.gateway);
 assert.equal(response.status,200);
 assert.match(response.headers.get('cache-control')!,/no-store/);
 assert.deepEqual(await response.json(),[
   {label:'DUP-EXACT',value:'FIRST · SECOND'},{label:'DUP-PARTIAL',value:'PARTIAL'},
   {label:'Stemmed',value:'A · B',date:'2026-04-17',nameOnly:true},
   {label:'Lost',value:'MINIMUM MARGIN',date:'2025-12-15'},
 ]);
 const {action,...p_query}=input;
 assert.deepEqual(f.calls,[{name:'eco_enquiry_vessel_history',args:{p_query}}]);
 for(const change of [{imo:'1'}, {ownerId:user.id}, {dataMode:'test'}, {products:[...input.products,...input.products]},
  {products:[{grade:'HSFO',quantityText:'-10'}]}, {products:[{grade:'VLSFO',quantityText:'90',remarks:'private'}]}]){
  assert.equal((await handleCommercialEnquiries(post({...input,...change}),config,f.gateway)).status,400);
 }
 assert.equal(f.calls.length,1);
 {
   const blocked=fixture(null), status=401;
   assert.equal((await handleCommercialEnquiries(post(input),config,blocked.gateway)).status,status);
   assert.deepEqual(blocked.calls,[]);
 }
});
test('draft batch cancellation accepts only selected receipt identifiers and revisions, never a send',async()=>{
 const batchId=randomUUID(),item={id:randomUUID(),inboxId:randomUUID(),expectedRevision:0};
 const body={action:'cancel-drafts',dataMode:'live',batchId,requestId:randomUUID(),items:[item]};
 const f=fixture();
 const submit=(change:object,key='batch')=>handleCommercialEnquiries(
   new Request(url+'?'+key+'='+batchId,post({...body,...change})),config,f.gateway);
 assert.equal((await submit({})).status,200);
 assert.deepEqual(f.calls,[{name:'eco_cancel_draft_batch',args:{p_input:body}}]);
 for(const change of [{items:[]},{items:[item,item]},{items:[item,{...item,id:randomUUID()}]},
   {items:[{...item,expectedRevision:-1}]},{items:[{...item,vessel:'EDIT'}]},{batchId:randomUUID()},
   {dataMode:'test'},{action:'cancel-batch'},{action:'confirm-batch'}]){
   assert.equal((await submit(change)).status,400);
 }
 assert.equal((await submit({},'sentBatch')).status,400);
 assert.equal(f.calls.length,1);
});
test('sent email batches check owner, LIVE mode and exact revision lists before a single RPC',async()=>{
 const batchId=randomUUID(),item={id:randomUUID(),expectedRevision:2};
 const body={action:'retry-batch',dataMode:'live',batchId,requestId:randomUUID(),items:[item]};
 const endpoint='?sentBatch='+batchId;
 const submit=(data:unknown, f=fixture())=>handleCommercialEnquiries(new Request(url+endpoint,post(data)),config,f.gateway);
 for(const action of ['retry-batch','cancel-batch']){
   const f=fixture();
   assert.equal((await submit({...body,action},f)).status,200);
   assert.deepEqual(f.calls,[{name:'eco_sent_email_batch',args:{p_input:{...body,action}}}]);
 }
 const explicit={...body,items:[{...item,unconfirmed:true}]};
 const unconfirmed=fixture();
 assert.equal((await submit(explicit,unconfirmed)).status,200);
 assert.deepEqual(unconfirmed.calls,[{name:'eco_sent_email_batch',args:{p_input:explicit}}]);
 for(const change of [{...explicit,action:'cancel-batch'},{items:[{...item,unconfirmed:false}]},{items:[]},{items:[item,item]},{items:[{...item,expectedRevision:0}]},{items:[{...item,vessel:'EDIT'}]},
   {action:'confirm-batch'},{action:'lost'},{batchId:randomUUID()},{dataMode:'test'},{ownerId:user.id}]){
   const f=fixture();
   assert.equal((await submit({...body,...change},f)).status,400);
   assert.deepEqual(f.calls,[]);
 }
 assert.equal((await submit(body,fixture(null))).status,401);
 const f=fixture();
 assert.equal((await handleCommercialEnquiries(get(endpoint+'&batch='+batchId),config,f.gateway)).status,400);
 for(const ownerId of [user.id,randomUUID()]){
   f.gateway.authenticatedRpc=async<T>()=>({batchId,ownerId:user.id,items:[{ownerId,batchId}]} as T);
   assert.equal((await handleCommercialEnquiries(get(endpoint),config,f.gateway)).status,ownerId===user.id?200:404);
 }
});
test('complete owned email batches use one RPC and reject skipped checks before dispatch',async()=>{
 const batchId=randomUUID(), items=[1,2].map(()=>({...payload(),source:{...payload().source,inboxId:randomUUID()}}));
 const batch={action:'confirm-batch',dataMode:'live',batchId,requestId:randomUUID(),items};
 const submit=(body:unknown, f=fixture())=>handleCommercialEnquiries(new Request(url+'?batch='+batchId,post(body)),config,f.gateway);
 const ok=fixture();
 assert.equal((await submit(batch,ok)).status,200);
 assert.deepEqual(ok.calls,[{name:'eco_write_email_batch',args:{p_input:batch}}]);
 for(const reviewed of [{imo:''},{eta:'33 AUG'},{portId:'port-tokyo'},{products:[]}]) {
   const f=fixture();
   const response=await submit({...batch,items:[items[0],{...items[1],reviewed:{...items[1].reviewed,...reviewed}}]},f);
   assert.equal(response.status,400);
   assert.deepEqual(f.calls,[]);
 }
 assert.equal((await submit({...batch,items:[items[0],items[0]]})).status,400);
 assert.equal((await submit({...batch,batchId:randomUUID()})).status,400);
 assert.equal((await submit(batch,fixture(null))).status,401);
 const f=fixture();
 f.gateway.authenticatedRpc=async<T>()=>({batchId,ownerId:randomUUID(),items:[]} as T);
 assert.equal((await handleCommercialEnquiries(get('?batch='+batchId),config,f.gateway)).status,404);
});
test('bulk send checks outstanding cautions, not the saved source warning list',()=>{
  const batchId=randomUUID(), items=[1,2].map(()=>({...payload(),source:{...payload().source,inboxId:randomUUID()}}));
  const batch={action:'confirm-batch',dataMode:'live',batchId,requestId:randomUUID(),items};
  const submit=(change:object)=>emailBatchWrite({...batch,items:[items[0],{...items[1],reviewed:{...items[1].reviewed,...change}}]},batchId);
  const warnings=[...enquirySourceWarnings('180CST'),incompleteYearWarning];
  const corrected={warnings,viscosity:['180cst max'],eta:'20 OCT 2027'};
  assert.throws(()=>submit({warnings}),ApiError);
  assert.throws(()=>submit({...corrected,viscosity:['120cst max']}),ApiError);
  assert.throws(()=>submit({...corrected,eta:'20 OCT 202'}),ApiError);
  assert.throws(()=>submit({...corrected,warnings:[...warnings,...enquirySourceWarnings('CBM')]}),ApiError);
  assert.deepEqual(submit(corrected).items[1].reviewed.warnings,warnings);
  const drafts=items.map(item=>({...item,action:'save',reviewed:{...item.reviewed,warnings}}));
  assert.deepEqual(emailBatchWrite({...batch,action:'save-batch',items:drafts},batchId).items,drafts);
});
test('commercial reads and writes require active authentication and LIVE',async()=>{
 for(const actor of [null,{...user,isActive:false},{...user,activated:false}]){const f=fixture(actor);for(const r of [get(),post(payload())])assert.equal((await handleCommercialEnquiries(r,config,f.gateway)).status,401);assert.deepEqual(f.calls,[]);}
 for(const r of [get('',{'X-Eco-Data-Mode':'test'}),new Request(url),post({...payload(),dataMode:'test'})]){const f=fixture();assert.equal((await handleCommercialEnquiries(r,config,f.gateway)).status,403);assert.deepEqual(f.calls,[]);}
});
test('Singapore queue requires admin or SPC, never manager/CREDIT membership; own creation needs neither',async()=>{
 for(const actor of [user,{...user,isManager:true}]){const f=fixture(actor);assert.equal((await handleCommercialEnquiries(get('?scope=singapore'),config,f.gateway)).status,403);assert.deepEqual(f.calls,[]);assert.equal((await handleCommercialEnquiries(post(payload()),config,f.gateway)).status,200);}
 for(const actor of [{...user,isAdmin:true},{...user,isSpcTrader:true}]){const f=fixture(actor);assert.equal((await handleCommercialEnquiries(get('?scope=singapore'),config,f.gateway)).status,200);}
});
test('traders and managers receive only confirmed loss summaries in the report scope', async () => {
  const stamp = '2026-12-01T00:00:00Z';
  const loss = {id:randomUUID(), ownerId:randomUUID(), revision:1, reference:'ECO-1', ownerName:'Synthetic', status:'confirmed',
    outcome:'lost', lostReason:'UNKNOWN', queue:null, vessel:'Sample', imo:'9876543', eta:'20 OCT', port:null,
    products:[{grade:'HSFO', quantityText:'100'}], createdAt:stamp, updatedAt:stamp, confirmedAt:stamp};
  for (const actor of [user, {...user,isManager:true}]) {
    const {gateway} = fixture(actor);
    for (const extra of [{}, {source:'PRIVATE'}, {queue:{}}, {outcome:'postponed'}, {status:'draft'}, {products:[{...loss.products[0], note:'PRIVATE'}]}]) {
      gateway.authenticatedRpc = async<T>() => ({items:[{...loss,...extra}],nextCursor:null} as T);
      const response = await handleCommercialEnquiries(get('?scope=lost-records'),config,gateway);
      assert.equal(response.status,Object.keys(extra).length ? 503 : 200);
      assert.doesNotMatch(await response.text(),/PRIVATE/);
    }
  }
});
test('the speed board requires a real SPC role and presents only standard trade fields', async () => {
  for (const [actor, mode, status] of [[null, 'live', 401], [user, 'live', 403], [{ ...user, isManager: true }, 'live', 403],
    [{ ...user, isSpcTrader: true }, 'test', 403]] as const) {
    const f = fixture(actor);
    assert.equal((await handleCommercialEnquiries(get('?board=1', { 'X-Eco-Data-Mode': mode }), config, f.gateway)).status, status);
    assert.deepEqual(f.calls, []);
  }
  const actor = { ...user, isSpcTrader: true };
  const row = { id: randomUUID(), revision: 1, buyerTrader: 'Synthetic Trader', vessel: 'SYNTHETIC SHIP', imo: '9876543',
    eta: '20 OCT', products: [{ grade: 'HSFO', quantityText: '100-200' }], rmk: false, viscosity: [], specialTerms: ['COQ REQUIRED'],
    updatedAt: '2026-10-14T10:00:00Z', event: 'created', delivery: 'sent', status: 'open', raw: 'PRIVATE SOURCE', group: 'PRIVATE GROUP' };
  const f = fixture(actor);
  f.gateway.authenticatedRpc = async <T>(name: string) => {
    assert.equal(name, 'eco_get_spc_speed_board');
    return { items: [row, {...row, id: randomUUID(), imo: ''}] } as T;
  };
  const response = await handleCommercialEnquiries(get('?board=1'), config, f.gateway);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const summary = await response.json();
  assert.equal(summary.account, actor.id);
  assert.equal(summary.items[0].text, 'SYNTHETIC SHIP (9876543) / SG 20 OCT / *HSFO 100-200 MT* / *COQ REQUIRED*');
  assert.equal(summary.items[1].text, '');
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE|reference/);
});
test('supplier board guards delta batches and individual reply lookups with real live SPC authority',async()=>{
  const id=randomUUID(), path='?board=2&reply='+id+'&revision=3';
  for(const suffix of ['?board=2','?board=2&ids='+id,path]) {
    for(const f of [fixture(user),fixture({...user,isManager:true})]) {
      assert.equal((await handleCommercialEnquiries(get(suffix),config,f.gateway)).status,403);
      assert.equal(f.calls.length,0);
    }
  }
  const f=fixture({...user,isSpcTrader:true});
  f.gateway.authenticatedRpc=async<T>(name:string,args?:Record<string,unknown>)=>{
    assert.equal(name,'eco_read_supplier_board');
    assert.deepEqual(args,{p_reply:id,p_revision:3});
    return {group:'Synthetic Desk',private:'excluded'} as T;
  };
  const r=await handleCommercialEnquiries(get(path),config,f.gateway);
  assert.deepEqual(await r.json(),{version:2,account:user.id,group:'Synthetic Desk'});
  for(const suffix of ['?board=2&token=bad','?board=2&ids=','?board=2&owner='+id,path+'&extra=1']) {
    assert.equal((await handleCommercialEnquiries(get(suffix),config,f.gateway)).status,400);
  }
});
test('only updated Speed Boards opt into the complete ongoing index', async () => {
  const f=fixture({...user,isSpcTrader:true});
  const token='a'.repeat(32), index=Array.from({length:265},()=>[randomUUID(),token]);
  f.gateway.authenticatedRpc=async<T>(name:string,args?:Record<string,unknown>)=>{
    assert.equal(name,'eco_read_supplier_board');
    assert.deepEqual(args,{p_token:token});
    return {token,index} as T;
  };
  const read = (suffix:string) => handleCommercialEnquiries(get('?board=2&token='+token+suffix),config,f.gateway);
  assert.equal((await (await read('')).json()).index.length,250);
  assert.deepEqual((await (await read('&all=1')).json()).index,index);
  assert.equal((await read('&all=0')).status,400);
  assert.equal((await read('&all=1&all=1')).status,400);
});
test('delivery reads and historical loss searches are scoped, bounded and independent', () => {
  const id=randomUUID(), q=(params:string)=>commercialQuery(new URL(url+'?'+params));
  assert.deepEqual(q('scope=workbench&ids='+id),{dataMode:'live',scope:'workbench',limit:25,ids:[id]});
  assert.deepEqual(q('scope=lost-records&search=VESSEL+26'),{dataMode:'live',scope:'lost-records',limit:25,search:'VESSEL 26'});
  for (const query of ['scope=mine&ids='+id,'scope=workbench&ids=','scope=workbench&ids='+id+','+id,
    'scope=workbench&ids='+id+'&cursor=2026-01-01T00:00:00Z|'+id,'scope=workbench&ids='+id+','+randomUUID()+'&limit=1',
    'scope=lost-records&ids='+id,'scope=lost-records&search='+'a'.repeat(161),'scope=workbench&search=test'])
    assert.throws(()=>q(query));
});
test('unambiguous query forwards owned detail and receipt lookup without caller ownership',()=>{
 const id=randomUUID();assert.deepEqual(commercialQuery(new URL(url+'?inboxId='+id)),{dataMode:'live',inboxId:id});assert.deepEqual(commercialQuery(new URL(url+'?id='+id)),{dataMode:'live',id});
 for(const q of ['?owner='+id,'?id='+id+'&scope=mine','?inboxId='+id+'&id='+id,'?limit=0','?limit=51','?limit=01','?scope=all','?limit=1&limit=2','?cursor='])assert.throws(()=>commercialQuery(new URL(url+q)));
});
test('strict reviewed/source schemas permit unresolved buyer but reject fabricated authority and invalid confirmed quantities',()=>{
 assert.equal(commercialMutation(payload()).reviewed.buyerId,null);
 for(const mutate of [(p:any)=>p.ownerId=user.id,(p:any)=>p.reviewed.countryCode='SG',(p:any)=>p.reviewed.buyerId='prototype',(p:any)=>p.reviewed.portId='Singapore',(p:any)=>p.source.receivedAt='2099-01-01',(p:any)=>p.reviewed.portId=null,(p:any)=>p.action=null,(p:any)=>p.reviewed.products.push(p.reviewed.products[0]),(p:any)=>p.reviewed.vessel='港'.repeat(167),(p:any)=>p.source.rawText='x'.repeat(20001),(p:any)=>p.reviewed.warnings=['\u0001']]){const p=payload();mutate(p);assert.throws(()=>commercialMutation(p));}
 for(const quantityText of ['0','200-100','1000001','1,00 MT','NaN','1e3','-1','1/-2']){const p=payload();p.reviewed.products[0].quantityText=quantityText;assert.throws(()=>commercialMutation(p));}
 for(const quantityText of ['1,000 MT','500/700','500–700','500—700','500 to 700 MTS','500 ~ 700 metric tonnes','100.12345',' 100 MT ','100\tMT','\t100 MT','\n100 MT\n','\u00a0100\u00a0MT\u00a0','\ufeff500\u2009to\u2009700\u3000MT']){const p=payload();p.reviewed.products[0].quantityText=quantityText;assert.equal(commercialMutation(p).reviewed.products[0].quantityText,quantityText);}
 const draft=payload();draft.action='save';draft.reviewed.portId=null as any;draft.reviewed.vessel='';draft.reviewed.products=[];assert.equal(commercialMutation(draft).action,'save');
});
test('outbound enquiries require a vessel, IMO, port, ETA and fuel line; drafts can be incomplete', () => {
  for (const missing of [{ vessel: '' }, { imo: '' }, { imo: '1234' }, { portId: null }, { eta: '' }, { products: [] }]) {
    const input = payload();
    const reviewed = {...input.reviewed,...missing};
    for (const action of ['confirm','amend','reoffer']) assert.throws(() => commercialMutation({...input,reviewed,action}));
    assert.equal(commercialMutation({...input,reviewed,action:'save'}).action, 'save');
  }
});
test('confirmed enquiries require at most one viscosity and a VLSFO line for that spec', () => {
  const request = payload();
  request.reviewed.viscosity = ['80cst min', '180cst max'];
  assert.throws(() => commercialMutation(request), /Select one VLSFO viscosity/);
  assert.equal(commercialMutation({ ...request, action: 'save' }).reviewed.viscosity.length, 2);
  request.reviewed.viscosity = ['180cst max'];
  assert.deepEqual(commercialMutation(request).reviewed.viscosity, ['180cst max']);
  request.reviewed.products[0].grade = 'HSFO';
  assert.throws(() => commercialMutation(request), /Confirm the VLSFO quantity/);
});
test('CSRF, body, route and content checks precede database operations',async()=>{
 for(const r of [post(payload(),{origin:'https://other.test'}),post(payload(),{'X-Eco-Request':''}),post(payload(),{'sec-fetch-site':'cross-site'}),post(payload(),{'content-type':'text/plain'}),post({huge:'x'.repeat(131073)}),get('/other'),new Request(url,{method:'DELETE'})]){const f=fixture();assert.ok((await handleCommercialEnquiries(r,config,f.gateway)).status>=400);assert.deepEqual(f.calls,[]);}
 const f=fixture();assert.equal((await handleCommercialEnquiries(post(payload(),{origin:config.deploymentOrigin!}),config,f.gateway)).status,200);
});
test('fixture register uses separate editor RPCs and rejects altered authority and dates', async () => {
  const resource = origin + '/api/enquiries/fixtures';
  const id = randomUUID();
  const put = (input: unknown) => new Request(resource, { method: 'POST', headers: { origin,
    'X-Eco-Data-Mode': 'live', 'X-Eco-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const read = () => new Request(resource + '?edit=' + id, { headers: { 'X-Eco-Data-Mode': 'live' } });
  const input = { action: 'update', dataMode: 'live', version: 'a'.repeat(32), requestId: randomUUID(), id, quantityReviewed: false,
    fields: { vessel: 'SYNTHETIC', imo: '9876543', date: '2026-11-25', eta: '2026-11-27', etaEnd: '2026-11-28',
      etaKind: 'range', etaReviewed: false, lines: [] } };
  const allowed = fixture();
  assert.equal((await handleCommercialEnquiries(read(), config, allowed.gateway)).status, 200);
  assert.equal((await handleCommercialEnquiries(put(input), config, allowed.gateway)).status, 200);
  assert.deepEqual(allowed.calls, [{ name: 'eco_get_fixture_editor', args: { p_id: id } },
    { name: 'eco_mutate_fixture_register', args: { p_input: input } }]);
  const rejected = fixture();
  const restore = { action: 'restore', id, version: input.version, requestId: randomUUID(), dataMode: 'live' };
  assert.equal((await handleCommercialEnquiries(put(restore), config, rejected.gateway)).status, 403);
  const admin = fixture({ ...user, isAdmin: true });
  assert.equal((await handleCommercialEnquiries(put(restore), config, admin.gateway)).status, 200);
  assert.deepEqual(admin.calls, [{ name: 'eco_mutate_fixture_register', args: { p_input: restore } }]);
  for (const bad of [{ ...input, version: 'invalid' }, { ...input, buyerTraderId: user.id },
    { ...input, fields: { ...input.fields, etaEnd: '2026-11-26' } }, { ...input, fields: { ...input.fields, imo: '123456' } }]) {
    assert.equal((await handleCommercialEnquiries(put(bad), config, rejected.gateway)).status, 400);
  }
  assert.deepEqual(rejected.calls, []);
});
test('fixture cancellation and reinstatement accept either editor version or pending-owner revision', async () => {
  const resource = origin + '/api/enquiries/fixtures';
  const id = randomUUID();
  const send = (input: unknown, f = fixture()) => handleCommercialEnquiries(new Request(resource, { method: 'POST', headers: {
    origin, 'X-Eco-Data-Mode': 'live', 'X-Eco-Request': '1', 'Content-Type': 'application/json',
  }, body: JSON.stringify(input) }), config, f.gateway);
  const base = { dataMode: 'live', id, requestId: randomUUID() };
  const cancel = { ...base, action: 'cancel', version: 'a'.repeat(32) };
  const reinstate = { ...base, action: 'reinstate', expectedRevision: 7 };
  const f = fixture();
  for (const input of [cancel, reinstate]) assert.equal((await send(input, f)).status, 200);
  assert.deepEqual(f.calls, [cancel, reinstate].map(input => ({ name: 'eco_change_fixture_cancellation', args: { p_input: input } })));
  for (const bad of [{ ...cancel, expectedRevision: 7 }, { ...reinstate, reason: 'unexpected' }, { ...reinstate, expectedRevision: 0 }]) {
    assert.equal((await send(bad)).status, 400);
  }
  const previous = fixture();
  const legacy = { ...base, action: 'cancel', expectedRevision: 7, reason: 'Existing client' };
  assert.equal((await send(legacy, previous)).status, 200);
  assert.deepEqual(previous.calls, [{ name: 'eco_mutate_fixture', args: { p_input: legacy } }]);
});
test('conflicts preserve409, outages fail503 without fallback; refreshed cookies remain private',async()=>{
 for(const error of [new ApiError(409,'This record changed.'),new Error('PRIVATE-SENTINEL')]){const f=fixture();f.gateway.cookies.push('eco=fixture; HttpOnly');f.gateway.authenticatedRpc=async()=>{throw error;};const r=await handleCommercialEnquiries(post(payload()),config,f.gateway);assert.equal(r.status,error instanceof ApiError?409:503);assert.match(r.headers.get('cache-control')??'',/private.*no-store/);assert.match(r.headers.get('set-cookie')??'',/HttpOnly/);assert.doesNotMatch(await r.text(),/PRIVATE-SENTINEL/);}
});
test('Node adapter bounds both parsed and streamed bodies',async()=>{
 function req(body?:unknown,chunks:Buffer[]=[]){return Object.assign(Readable.from(chunks),{method:'POST',url:'/api/enquiries/records',headers:{'content-type':'application/json'},...(body===undefined?{}:{body})}) as IncomingMessage & {body?:unknown};}
 const p=payload();assert.deepEqual(await (await commercialNodeRequest(req(p),origin)).json(),p);assert.deepEqual(await (await commercialNodeRequest(req(undefined,[Buffer.from(JSON.stringify(p))]),origin)).json(),p);
 for(const r of [req('x'.repeat(131073)),req(undefined,[Buffer.alloc(131073)])])await assert.rejects(commercialNodeRequest(r,origin),/too large/);
});

test('personal endpoints never forward a mismatched RPC response, including to administrators and SPC traders', async () => {
  for (const actor of [user, {...user,isManager:true}, {...user,isAdmin:true}, {...user,isSpcTrader:true}]) {
    const {gateway}=fixture(actor);
    const foreign={ownerId:randomUUID(),vessel:'PRIVATE VESSEL'};
    gateway.authenticatedRpc=async<T>()=>({items:[{ownerId:actor.id},foreign],item:foreign,nextCursor:null} as T);
    for(const suffix of ['?scope=mine','?scope=workbench','?scope=lost','?scope=lost-records','?scope=singapore','?id='+randomUUID(),'?inboxId='+randomUUID()]){
      const response=await handleCommercialEnquiries(get(suffix),config,gateway);
      assert.equal(response.ok,false);
      assert.doesNotMatch(await response.text(),/PRIVATE VESSEL/);
    }
  }
});
