import { applySchemaMigrations } from './fixtures/migrations.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
const exec=promisify(execFile),lit=v=>`'${String(v).replaceAll("'","''")}'`,json=v=>`${lit(JSON.stringify(v))}::jsonb`;
const users=Array.from({length:4},()=>randomUUID()),sessions=users.map(()=>randomUUID()),sourceId=randomUUID(),inboxIds=users.map(()=>randomUUID());
const payload=extra=>({dataMode:'live',requestId:randomUUID(),id:randomUUID(),expectedRevision:0,action:'save',source:{rawText:'SYNTHETIC ORIGINAL PRIVATE',parsed:null,parserVersion:null,inboxId:null},reviewed:{vessel:'SYNTHETIC VESSEL',imo:'9876543',eta:'20 OCT',portId:'port-singapore',buyerText:'PRIVATE BUYER',buyerId:null,products:[{grade:'VLSFO',quantityText:'100-200'}],remarks:'PRIVATE REMARKS',rmk:false,viscosity:[],formattedText:'PRIVATE FORMATTED',warnings:['PRIVATE WARNING']},...extra});
test('commercial enquiry isolation, atomic confirmation and durable retry on isolated PostgreSQL17',async t=>{
 const bin=process.env.ECO_NATIVE_PG_BIN;assert.ok(bin&&isAbsolute(bin));assert.match((await exec(join(bin,'postgres'),['--version'])).stdout,/PostgreSQL\) 17\./);
 const root=await mkdtemp(join(tmpdir(),'eco-commercial-pg-')),socket=join(root,'socket'),data=join(root,'data');await mkdir(socket,{mode:0o700});
 const env={PATH:process.env.PATH,LANG:'C',LC_ALL:'C',PGPASSFILE:join(root,'none')};let started=false;
 const query=async sql=>(await exec(join(bin,'psql'),['-X','-q','-A','-t','--no-password','-h',socket,'-p','55497','-U','eco_fixture','-d','postgres','-v','ON_ERROR_STOP=1','-c',sql],{env,maxBuffer:10*1024*1024})).stdout.trim();
 const as=(i,sql,extra={})=>query(`begin;set local role authenticated;do $$begin perform set_config('request.jwt.claims',${lit(JSON.stringify({sub:users[i],session_id:sessions[i],aal:'aal1',...extra}))},true);end$$;${sql};commit;`);
 const call=async(i,name,input)=>JSON.parse(await as(i,`select public.${name}(${json(input)})`));
 const mutate=(i,input)=>call(i,'eco_mutate_commercial_enquiry',input),get=(i,extra={})=>call(i,'eco_get_commercial_enquiries',{dataMode:'live',...extra});
 const vesselHistory=(i,extra={})=>call(i,'eco_enquiry_vessel_history',{
   dataMode:'live',imo:'9876543',vessel:'SYNTHETIC VESSEL',products:payload().reviewed.products,...extra,
 });
 const seed=async()=>{
  await query(`truncate eco_private.dispatch_alerts,eco_private.whatsapp_deliveries,eco_private.whatsapp_dispatchers,eco_private.whatsapp_routes,eco_private.fixture_supply_lines,eco_private.fixture_bookings,eco_private.commercial_enquiry_mutations,eco_private.commercial_enquiry_history,eco_private.commercial_enquiry_queue,eco_private.commercial_enquiries restart identity;truncate eco_private.administration_events,eco_private.administration_requests;truncate eco_private.inbox_mutations,eco_private.inbox_messages,eco_private.inbox_sender_bindings,eco_private.inbox_sources;truncate auth.users cascade;
   insert into auth.users(id,email,email_confirmed_at,encrypted_password) values ${users.map((id,i)=>`(${lit(id)},${lit(`commercial-fixture-${i}@example.test`)},now(),'synthetic')`).join(',')};
   update eco_private.users set office_id='hk',display_name='Synthetic Trader',is_active=true,activated_at=now(),is_admin=id=${lit(users[0])},is_spc_trader=id=${lit(users[2])},is_manager=id=${lit(users[3])};
   insert into auth.sessions(id,user_id) values ${users.map((id,i)=>`(${lit(sessions[i])},${lit(id)})`).join(',')};
   insert into eco_private.inbox_sources(id,provider,account_id,destination_id,channel,identity_namespace,sender_authority) values(${lit(sourceId)},'fixture','fixture-account','fixture-destination','whatsapp','fixture-v1','manual');
   insert into eco_private.inbox_messages(id,source_id,provider,account_id,destination_id,provider_message_id,fingerprint,channel,sender_identity,sender_display,owner_id,status,raw_text,received_at) values ${users.map((id,i)=>`(${lit(inboxIds[i])},${lit(sourceId)},'fixture','fixture-account','fixture-destination',${lit('fixture-'+i)},repeat('a',64),'whatsapp','fixture-sender','Synthetic Sender',${lit(id)},'accepted','SYNTHETIC ORIGINAL PRIVATE',now())`).join(',')};`);
 };
 try{
  await exec(join(bin,'initdb'),['-D',data,'-U','eco_fixture','-A','trust','--no-locale','--encoding=UTF8'],{env});
  await exec(join(bin,'pg_ctl'),['-D',data,'-l',join(root,'server.log'),'-o',`-k ${socket} -p 55497 -c listen_addresses=''`,'-w','start'],{env});started=true;
  assert.equal(await query("select current_setting('listen_addresses')"),'');assert.equal(await query('select inet_server_addr() is null'),'t');
  await query(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,encrypted_password text,raw_app_meta_data jsonb not null default '{}');
   create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);
   create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
   create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
   grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;`);
    await applySchemaMigrations(query);
  assert.deepEqual(JSON.parse(await query("select eco_private.whatsapp_special_terms('rmk500 / private note / MGO s0.5% max / COQ REQUIRED / RMK500')")),
    ['RMK500','MGO S0.5% MAX','COQ REQUIRED']);
  await query("insert into eco_private.offices values('hk','Hong Kong'),('sg','Singapore'),('CREDIT','Credit') on conflict do nothing");
  await t.test('no fabricated data, private tables/RLS and RPC privileges',async()=>{
   for(const table of ['commercial_enquiries','commercial_enquiry_queue','commercial_enquiry_mutations','commercial_enquiry_history']){
    assert.equal(await query(`select count(*) from eco_private.${table}`),'0');assert.equal(await query(`select relrowsecurity from pg_class where oid='eco_private.${table}'::regclass`),'t');
    for(const role of ['anon','authenticated','service_role'])await assert.rejects(query(`set role ${role};select * from eco_private.${table}`),/permission denied/);
   }
   for(const name of ['eco_split_enquiry','eco_get_commercial_enquiries','eco_mutate_commercial_enquiry','eco_enquiry_vessel_history','eco_write_email_batch','eco_sent_email_batch','eco_cancel_draft_batch'])for(const role of ['anon','service_role'])await assert.rejects(query(`set role ${role};select public.${name}('{}')`),/permission denied/);
   assert.equal(await query("select migration_head from eco_private.platform_versions where component='commercial-enquiries'"),'20270102122708');
  });
  await t.test('a late count blocks stale single sends and requires the matching count or explicit keep single',async()=>{
   await seed();
   const msg=inboxIds[1],request= randomUUID();
   const input=payload();input.source.inboxId=msg;
   const item=(await mutate(1,input)).item;
   await query(`insert into eco_private.whatsapp_split_requests(id,source_id,reply_id,original_id,sender_identity,owner_id,requested,received_at)
    values(${lit(request)},${lit(sourceId)},'fixture-reply','fixture-1','fixture-sender',${lit(users[1])},2,clock_timestamp())`);
   const confirm=payload({...input,action:'confirm',requestId:randomUUID(),expectedRevision:item.revision});
   await assert.rejects(mutate(1,confirm),/Review multiple/);
   const cmd={action:'split',dataMode:'live',id:item.id,expectedRevision:item.revision,requestId:randomUUID(),splitRequestId:request,parts:[]};
   await assert.rejects(call(1,'eco_split_enquiry',{...cmd,parts:input.source.rawText.split(' ')}),/count/);
   await assert.rejects(call(1,'eco_split_enquiry',{...cmd,splitRequestId:null}),/Reply changed/);
   assert.equal((await call(1,'eco_split_enquiry',cmd)).kept,true);
   assert.equal((await mutate(1,confirm)).item.status,'confirmed');
  });
  await t.test('only an unsent owned draft can be partitioned once, without changing source or creating delivery',async()=>{
   await seed();
   const parts=['TEST NORTH / SG 11 MAR / VLSFO 100MT\n','TEST SOUTH / SG 11 MAR / LSMGO 80MT'];
   const draft=payload({workingText:parts.join('')});
   const item=(await mutate(1,draft)).item;
   const split={dataMode:'live',id:item.id,action:'split',requestId:randomUUID(),expectedRevision:item.revision,splitRequestId:null,parts};
   const apply=(v=split,i=1)=>call(i,'eco_split_enquiry',v);
   await assert.rejects(apply(split,0),/Draft changed/);
   for(const changes of [{parts:[]},{parts:parts.slice().reverse()},{parts:[...parts,' ']},{expectedRevision:0},{splitRequestId:randomUUID()}])
    await assert.rejects(apply({...split,...changes}));
   const result=await apply();
   assert.deepEqual(await apply(),result);
   await assert.rejects(apply({...split,requestId:randomUUID()}),/Draft changed/);
   const read=i=>as(i,`select public.eco_get_email_batch(${lit(result.batchId)})`).then(JSON.parse);
   await assert.rejects(read(0),/No outstanding/);
   assert.deepEqual((await read(1)).items.map(r=>r.rawText),parts);
   assert.equal(await query('select count(*) from eco_private.commercial_enquiry_queue'),'0');
   const sent=(await mutate(1,payload({action:'confirm'}))).item;
   await assert.rejects(apply({...split,id:sent.id,expectedRevision:sent.revision,requestId:randomUUID()}),/Draft changed/);
  });
  await t.test('cancel selected NEW batch members atomically, retaining unselected and sent enquiries',async()=>{
    await seed();
    const parts=['TEST A\n','TEST B\n','TEST C\n','TEST D'];
    const original=(await mutate(1,payload({workingText:parts.join('')}))).item;
    const {batchId}=await call(1,'eco_split_enquiry',{action:'split',dataMode:'live',id:original.id,
      expectedRevision:original.revision,requestId:randomUUID(),splitRequestId:null,parts});
    const read=()=>as(1,`select public.eco_get_email_batch(${lit(batchId)})`).then(JSON.parse);
    const rows=(await read()).items;
    const store=(i,action)=>mutate(1,payload({action,source:{rawText:rows[i].rawText,inboxId:rows[i].inboxId,parsed:null,parserVersion:null}})).then(r=>r.item);
    const draft=await store(1,'save'),sent=await store(2,'confirm');
    const target=(i,record)=>({inboxId:rows[i].inboxId,id:record?.id??randomUUID(),expectedRevision:record?.revision??0});
    const a=target(0),b=target(1,draft);
    const body={batchId,requestId:randomUUID(),dataMode:'live',action:'cancel-drafts',items:[a,b]};
    const cancel=(change={},i=1)=>call(i,'eco_cancel_draft_batch',{...body,...change});
    await assert.rejects(cancel({},0),/not found/);
    await assert.rejects(cancel({dataMode:'test'}));
    await assert.rejects(cancel({items:[a,a]}),/Duplicate/);
    await assert.rejects(cancel({items:[a,{...b,inboxId:inboxIds[1]}]}),/current batch/);
    await assert.rejects(cancel({items:[a,{...b,expectedRevision:0}]}),/revision conflict/);
    await assert.rejects(cancel({items:[a,target(2,sent)]}),/revision conflict/);
    assert.equal((await read()).items[0].record,null);
    const result=await cancel();
    assert.deepEqual(result.ids,[a.id,b.id]);
    assert.deepEqual(await cancel(),result);
    await assert.rejects(cancel({items:[a]}),/payload conflict/);
    assert.deepEqual((await read()).items.map(r=>r.rawText),[parts[3]]);
    assert.equal((await get(1,{id:a.id})).item.source.rawText,parts[0]);
    assert.deepEqual((await get(1,{id:b.id})).item.reviewed,draft.reviewed);
    for(const {id} of [a,b])assert.equal((await get(1,{id})).item.outcome,'cancelled');
    assert.deepEqual((await get(1,{id:sent.id})).item,sent);
    assert.equal(await query(`select count(*) from eco_private.commercial_enquiry_queue where enquiry_id in (${lit(a.id)},${lit(b.id)})`),'0');
  });
  await t.test('only the assigned owner can select an SPC group and replies and retries keep that choice',async()=>{
    await seed();
    await query(`insert into eco_private.whatsapp_routes(centre,owner_id,group_name,msc_group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[1])},'Synthetic direct','Synthetic fleet',false,now()),
      ('singapore',${lit(users[2])},'Synthetic fleet',null,false,now())`);
    const groups={private:'Synthetic direct',msc:'Synthetic fleet'};
    assert.deepEqual((await get(1,{scope:'workbench'})).spcGroups,groups);
    assert.equal((await get(2,{scope:'workbench'})).spcGroups,undefined);
    assert.equal(JSON.parse(await as(1,'select public.eco_whatsapp_route()')).routes[0].mscGroupName,groups.msc);
    const input=payload({action:'confirm'});
    await assert.rejects(mutate(1,input),/Check the SPC destination/);
    await assert.rejects(mutate(1,{...input,spcDestination:'Synthetic fleet'}),/Invalid SPC destination/);
    await assert.rejects(mutate(2,{...input,spcDestination:'msc'}),/Check the SPC destination/);
    assert.equal((await get(1)).items.length,0);
    const scopes=new Set();
    for(const [spcDestination,group] of Object.entries(groups)){
      const p=payload({action:'confirm',spcDestination});
      const saved=await mutate(1,p);
      assert.equal(saved.item.queue.spcDestination,spcDestination);
      assert.deepEqual(await mutate(1,p),saved);
      const original=()=>query(`select group_name from eco_private.whatsapp_deliveries where enquiry_id=${lit(p.id)}`);
      assert.equal(await original(),group);
      const reply=async()=>JSON.parse(await as(2,`select public.eco_read_supplier_board(null,null,${lit(p.id)},1)`));
      assert.deepEqual(await reply(),{group});
      const feed=JSON.parse(await as(2,'select public.eco_read_supplier_board()'));
      const {replyScope}=feed.items.find(row=>row.id===p.id);
      assert.match(replyScope,/^[0-9a-f]{32}$/);
      assert.ok(!scopes.has(replyScope));
      scopes.add(replyScope);
      await assert.rejects(mutate(1,{...p,action:'amend',expectedRevision:1,requestId:randomUUID(),spcDestination:spcDestination==='msc'?'private':'msc'}),/Invalid SPC destination/);
      await mutate(1,{action:'retry-delivery',id:p.id,dataMode:'live',requestId:randomUUID(),expectedRevision:1});
      assert.equal(await original(),group);
    }
    // The same destination snapshot must survive a real claim, amendment and reoffer.
    const token='7'.repeat(64);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])};
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at)
        values('singapore',${lit(users[0])},'Synthetic device',true,now())`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(token)})`);
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(token)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    await op('heartbeat');
    const p=payload({action:'confirm',spcDestination:'msc'});
    let item=(await mutate(1,p)).item;
    const send=async()=>{
      const {job}=await op('claim');
      assert.equal(job.id,p.id);
      assert.equal(job.groupName,groups.msc);
      assert.equal((await op('reserve',job)).accepted,true);
      assert.equal((await op('sent',job)).accepted,true);
    };
    await send();
    const edit=async(action,eta)=>{item=(await mutate(1,{action,id:p.id,requestId:randomUUID(),expectedRevision:item.revision,
      dataMode:'live',...(eta?{source:p.source,reviewed:{...p.reviewed,eta}}:{})})).item;};
    await edit('amend','21 OCT');
    await send();
    await edit('postpone');
    await edit('reoffer','22 OCT');
    await send();
    assert.equal(item.queue.spcDestination,'msc');
  });
  await t.test('own draft survives new sessions; admin cannot read private details; queue is a strict projection',async()=>{
   await seed();const input=payload();const saved=await mutate(1,input);assert.equal(saved.item.status,'draft');assert.equal(saved.item.revision,1);assert.equal(saved.item.source.rawText,input.source.rawText);assert.equal(saved.item.reference,'ECO-00000001');
   const replacement=randomUUID();await query(`insert into auth.sessions(id,user_id) values(${lit(replacement)},${lit(users[1])})`);
   assert.deepEqual(JSON.parse(await as(1,`select public.eco_get_commercial_enquiries(${json({dataMode:'live',id:input.id})})`,{session_id:replacement})).item,saved.item);
   for(const i of [0,2,3])await assert.rejects(get(i,{id:input.id}),/not found/);
   assert.equal((await get(1)).items.length,1);assert.equal((await get(0)).items.length,0);assert.equal((await get(0,{scope:'singapore'})).items.length,0);
   const confirmed=await mutate(1,{...input,requestId:randomUUID(),expectedRevision:1,action:'confirm'});assert.equal(confirmed.item.queue.status,'awaiting_connection');assert.equal(confirmed.item.revision,2);
   for (const i of [0,2,3]) {
     for (const scope of ['workbench','mine',...(i===3?[]:['singapore'])]) {
       assert.deepEqual(await get(i,{scope}),{items:[],nextCursor:null});
     }
     await assert.rejects(get(i,{id:input.id}),/not found/);
   }
   for(const i of [0,2]){const own=await mutate(i,payload({action:'confirm'}));const page=await get(i,{scope:'singapore'});assert.deepEqual(page.items.map(item=>item.id),[own.item.id]);assert.doesNotMatch(JSON.stringify(page),/PRIVATE|rawText|buyer|source|remarks|formattedText|warnings/);assert.deepEqual(Object.keys(page.items[0]).sort(),['id','reference','ownerId','ownerName','revision','status','vessel','imo','eta','products','port','queue','createdAt','updatedAt','confirmedAt'].sort());}
   for(const i of [1,3])await assert.rejects(get(i,{scope:'singapore'}),/Forbidden/);
   await query(`update eco_private.users set office_id='CREDIT' where id=${lit(users[3])}`);await assert.rejects(get(3,{scope:'singapore'}),/Forbidden/);
  });
  await t.test('retry receipt exact payload, concurrent calls, CAS and one atomic queue intent',async()=>{
   await seed();const input=payload({action:'confirm'});const results=await Promise.all(Array.from({length:6},()=>mutate(1,input)));assert.ok(results.every(r=>JSON.stringify(r)===JSON.stringify(results[0])));
   for(const table of ['commercial_enquiries','commercial_enquiry_queue','commercial_enquiry_mutations','commercial_enquiry_history'])assert.equal(await query(`select count(*) from eco_private.${table}`),'1');
   await assert.rejects(mutate(1,{...input,reviewed:{...input.reviewed,vessel:'CHANGED'}}),/Request payload conflict/);
   await assert.rejects(mutate(1,{...input,requestId:randomUUID(),expectedRevision:1}),/revision conflict/);
   await assert.rejects(mutate(0,{...input,requestId:randomUUID(),expectedRevision:1}),/not found/);
   const draft=payload(),saved=await mutate(1,draft);const attempts=await Promise.allSettled(['A','B'].map(vessel=>mutate(1,{...draft,requestId:randomUUID(),expectedRevision:saved.item.revision,reviewed:{...draft.reviewed,vessel}})));
   assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);assert.equal((await get(1,{id:draft.id})).item.revision,2);
   assert.doesNotMatch(await query("select details::text from eco_private.administration_events where action like 'commercial-enquiry-%'"),/PRIVATE|rawText|buyer/);
  });
  await t.test('original owned inbox linkage immutable, exact raw preserved, unique across fresh requests and reload',async()=>{
   await seed();const input=payload();input.source.inboxId=inboxIds[1];assert.deepEqual(await get(1,{inboxId:inboxIds[1]}),{item:null});const saved=await mutate(1,input);
   assert.deepEqual((await get(1,{inboxId:inboxIds[1]})).item,saved.item);await assert.rejects(get(0,{inboxId:inboxIds[1]}),/not found/);
   await assert.rejects(mutate(1,{...input,id:randomUUID(),requestId:randomUUID()}),/already exists/);
   await assert.rejects(mutate(0,{...input,id:randomUUID(),requestId:randomUUID()}),/Owned inbox/);
   await assert.rejects(mutate(1,{...input,requestId:randomUUID(),expectedRevision:1,source:{...input.source,rawText:'ALTERED'}}),/source cannot change/);
   const other=payload();other.source.inboxId=inboxIds[2];other.source.rawText='ALTERED';await assert.rejects(mutate(2,other),/Owned inbox/);
   await query(`update eco_private.inbox_messages set status='quarantined',owner_id=null,raw_text=null,sender_display=null,reason='unknown_sender' where id=${lit(inboxIds[2])}`);other.source.rawText=input.source.rawText;await assert.rejects(mutate(2,other),/Owned inbox/);
  });
  await t.test('draft unknown port allowed; canonical confirm without buyer; non-Singapore never queues',async()=>{
   await seed();const input=payload();input.reviewed.portId=null;input.reviewed.buyerText=null;input.reviewed.products=[];input.reviewed.vessel='';await mutate(1,input);
   await assert.rejects(mutate(1,{...input,requestId:randomUUID(),expectedRevision:1,action:'confirm'}),/Complete/);
   for(const portId of ['port-singapore','port-tokyo']){const p=payload({action:'confirm'});p.reviewed.buyerText=null;p.reviewed.portId=portId;const r=await mutate(1,p);assert.equal(r.item.port.id,portId);assert.equal(r.item.queue?.status,portId==='port-singapore'?'awaiting_connection':undefined);}
   assert.equal(await query('select count(*) from eco_private.commercial_enquiry_queue'),'1');
  });
  await t.test('direct RPC validates full input and cannot smuggle routing, ownership or malformed fields',async()=>{
   await seed();const changes=[p=>p.dataMode='test',p=>delete p.dataMode,p=>p.ownerId=users[0],p=>p.expectedRevision=-1,p=>p.action=null,p=>p.reviewed.portId='SINGAPORE',p=>p.reviewed.countryCode='SG',p=>p.reviewed.buyerId='prototype',p=>p.source.rawText='港'.repeat(6667),p=>p.source.receivedAt='2099-01-01',p=>p.reviewed.rmk='true',p=>p.reviewed.products.push(p.reviewed.products[0]),p=>p.reviewed.warnings=['\u0001'],p=>p.reviewed.viscosity=['180']];
   for(const change of changes){const p=payload({action:'confirm'});change(p);await assert.rejects(mutate(1,p),/Invalid|Unknown|connected|LIVE|Duplicate/);}
   for(const quantityText of ['0','200-100','1000001','1e3','1,00 MT','NaN','-1','1/-2']){const p=payload({action:'confirm'});p.reviewed.products[0].quantityText=quantityText;await assert.rejects(mutate(1,p),/Invalid quantity/);}
   assert.equal(await query('select count(*) from eco_private.commercial_enquiries'),'0');
   const missingImo = payload();
   missingImo.reviewed.imo = '';
   const draft = await mutate(1,missingImo);
   assert.equal(draft.item.status,'draft');
   const outbound = {...missingImo,action:'confirm',expectedRevision:draft.item.revision,requestId:randomUUID()};
   await assert.rejects(mutate(1,outbound),/seven-digit IMO/);
   assert.equal(await query('select count(*) from eco_private.commercial_enquiry_queue'),'0');
   assert.equal((await get(1,{id:draft.item.id})).item.status,'draft');
   for(const quantityText of ['1,000 MT','500/700','500–700','500—700','500 to 700 MTS','500 ~ 700 metric tonnes','100.12345',' 100 MT ','100\tMT','\t100 MT','\n100 MT\n','\u00a0100\u00a0MT\u00a0','\ufeff500\u2009to\u2009700\u3000MT']){const p=payload({action:'confirm'});p.reviewed.products[0].quantityText=quantityText;assert.equal((await mutate(1,p)).item.products[0].quantityText,quantityText);}
  });
  await t.test('no revoked/inactive/unconfirmed/expired/access-hold sessions or missing MFA can read or write',async()=>{
   for(const sql of [`update eco_private.users set is_active=false where id=${lit(users[1])}`,`update auth.sessions set not_after=now()-interval '1 second' where id=${lit(sessions[1])}`,`insert into eco_private.revoked_sessions(session_id,user_id) values(${lit(sessions[1])},${lit(users[1])})`,`update eco_private.users set mfa_required=true where id=${lit(users[1])}`,`update auth.users set email_confirmed_at=null where id=${lit(users[1])}`,`update eco_private.users set access_hold_request=${lit(randomUUID())} where id=${lit(users[1])}`]){await seed();await query(sql);await assert.rejects(get(1),/Unauthorized/);await assert.rejects(mutate(1,payload()),/Unauthorized/);}
   await seed();await assert.rejects(as(1,`select public.eco_get_commercial_enquiries(${json({dataMode:'live'})})`,{session_id:randomUUID()}),/Unauthorized/);
  });
  await t.test('stable bounded keyset lists and malformed query rejection',async()=>{
   await seed();const ids=[];for(let i=0;i<5;i++){
     ids.push((await mutate(2,payload({action:'confirm'}))).item.id);
     await mutate(1,payload({action:'confirm'}));
   }
   for(const scope of ['mine','workbench','singapore']){const seen=[];let cursor;do{const page=await get(2,{scope,limit:2,...(cursor?{cursor}:{})});seen.push(...page.items.map(x=>x.id));cursor=page.nextCursor;}while(cursor);assert.deepEqual(seen,ids.toReversed());}
   for(const extra of [{limit:0},{limit:51},{limit:'1'},{cursor:'infinity|'+randomUUID()},{scope:'all'},{id:ids[0],limit:2},{inboxId:inboxIds[1],id:ids[0]},{owner:users[1]}])await assert.rejects(get(1,extra),/Invalid/);
   await assert.rejects(get(1,{dataMode:'test'}),/LIVE/);
  });
  await t.test('paged reads keep pending jobs private, search older losses and never evict open board entries', async () => {
   await seed();
   const oldest = (await mutate(1,payload({action:'confirm'}))).item.id;
   const peer = (await mutate(2,payload({action:'confirm'}))).item.id;
   const board = (args='') => as(2,'select public.eco_read_supplier_board('+args+')').then(JSON.parse);
   const insert = async (count, lost) => query(`
    with copies as (
      insert into eco_private.commercial_enquiries
        (id,owner_id,owner_name,revision,status,source,reviewed,port,created_at,updated_at,confirmed_at,disposition,lost_reason)
      select gen_random_uuid(),e.owner_id,e.owner_name,1,'confirmed',e.source,
        e.reviewed||jsonb_build_object('vessel',case when n=1 then 'OLDER VESSEL' else 'TEST '||n end),
        e.port,now()+n*interval '1 second',now()+n*interval '1 second',now(),
        ${lost ? "'lost','UNKNOWN'" : "'open',null"}
      from generate_series(1,${count}) n cross join eco_private.commercial_enquiries e where e.id=${lit(oldest)}
      returning id,owner_id
    ) insert into eco_private.commercial_enquiry_queue(enquiry_id,centre,queued_by)
      select id,'singapore',owner_id from copies`);
   await insert(260,true);
   assert.ok((await board()).items.some(item=>item.id===oldest));
   const losses = {scope:'lost-records'};
   assert.ok(!(await get(2,losses)).items.some(row=>row.vessel==='OLDER VESSEL'));
   assert.deepEqual((await get(2,{...losses,search:'oLdEr VeSsEl'})).items.map(row=>row.vessel),['OLDER VESSEL']);
   for (const search of ['PRIVATE BUYER','PRIVATE REMARKS','%','_'])
    assert.deepEqual((await get(2,{...losses,search})).items,[]);
   const first = await get(2,{...losses,search:'unknown',limit:2});
   const second = await get(2,{...losses,search:'unknown',limit:2,cursor:first.nextCursor});
   assert.equal(new Set([...first.items,...second.items].map(row=>row.id)).size,4);
   await insert(251,false);
   const legacy = await board();
   assert.equal(legacy.items.length,250);
   assert.ok(legacy.items.every(item=>item.status==='open'));
   const all = await board(lit('0'.repeat(32)));
   assert.equal(all.index.length,253+250);
   assert.equal(all.index[252][0],oldest);
   assert.deepEqual(await board(lit(all.token)),{token:all.token});
   assert.equal((await board('null,array['+lit(oldest)+'::uuid]')).items[0].id,oldest);
   const mine = await get(1,{scope:'workbench',ids:[oldest,peer]});
   assert.deepEqual(mine.items.map(row=>row.id),[oldest]);
   assert.equal(mine.nextCursor,null);
   for (const query of [{...losses,ids:[oldest]},{scope:'workbench',search:'x'},
     {scope:'workbench',ids:[]},{...losses,search:'a'.repeat(161)}])
    await assert.rejects(get(1,query),/Invalid/);
  });
  await t.test('operator removal of exact synthetic enquiry cascades only its queue, history and receipts',async()=>{
   await seed();const first=await mutate(1,payload({action:'confirm'})),second=await mutate(1,payload({action:'confirm'}));await query(`delete from eco_private.commercial_enquiries where id=${lit(first.item.id)}`);
   for(const table of ['commercial_enquiry_queue','commercial_enquiry_history','commercial_enquiry_mutations']){assert.equal(await query(`select count(*) from eco_private.${table} where enquiry_id=${lit(first.item.id)}`),'0');assert.equal(await query(`select count(*) from eco_private.${table} where enquiry_id=${lit(second.item.id)}`),'1');}
   assert.equal((await get(1)).items.length,1);
  });
  await t.test('vessel history projects only same-IMO open peer matches and loss dates and reasons', async () => {
   await seed();
   await query(`update eco_private.users set display_name=case when id=${lit(users[1])} then 'Trader A' else 'Trader B' end`);
   const confirm=async(i,fields={})=> (await mutate(i,payload({action:'confirm',reviewed:{...payload().reviewed,...fields}}))).item;
   await confirm(0);
   const other=await confirm(1,{vessel:'NEW NAME',eta:'21 OCT',products:[{grade:'VLSFO',quantityText:'100.00 – 200 MT'}]});
   await confirm(2,{products:[{grade:'LSMGO',quantityText:'100-200'}]});
   await confirm(2,{imo:'1234567'});
   await mutate(1,payload());
   assert.deepEqual(await vesselHistory(0),{peers:[{trader:'Trader A',exact:true},{trader:'Trader B',exact:false}],stems:[],losses:[]});
   assert.deepEqual((await vesselHistory(0,{products:[]})).peers,[]);
   assert.deepEqual((await vesselHistory(1)).peers,[{trader:'Trader B',exact:true},{trader:'Trader B',exact:false}]);
   assert.deepEqual((await vesselHistory(0,{imo:'1111111'})),{peers:[],stems:[],losses:[]});
   assert.equal((await get(0)).items.length,1);
   await mutate(1,{dataMode:'live',id:other.id,expectedRevision:other.revision,requestId:randomUUID(),action:'lost',lostReason:'NOT TIMELY OFFERED'});
   const after=await vesselHistory(0);
   assert.deepEqual(after.peers,[{trader:'Trader B',exact:false}]);
   assert.deepEqual(after.losses,[{date:await query("select (now() at time zone 'Asia/Hong_Kong')::date"),reason:'NOT TIMELY OFFERED'}]);
   for(const extra of [{imo:''},{imo:'987654'}, {dataMode:'test'}, {ownerId:users[0]}]) await assert.rejects(vesselHistory(1,extra));
   assert.equal(await query("select has_function_privilege('anon','public.eco_enquiry_vessel_history(jsonb)','execute')"),'f');
  });
  await t.test('buyer assignment, supplier confirmation and split fuel lines are atomic and account scoped', async () => {
   await seed();
   const input=payload({action:'confirm'});
   const enquiry=(await mutate(1,input)).item;
   const supplierA=randomUUID(),supplierB=randomUUID();
   await query(`insert into eco_private.suppliers (id,source_key,record) values
      (${lit(supplierA)},'test-shared-a','{"countryCode":"SG","legalName":"Synthetic A Ltd","shortName":"SYNTHETIC A"}'),
      (${lit(supplierB)},'test-shared-b','{"countryCode":"SG","legalName":"Synthetic B Ltd","shortName":"SYNTHETIC B"}')`);
   const write=(i,extra)=>call(i,'eco_mutate_fixture',{dataMode:'live',...extra});
   const read=(i,extra)=>call(i,'eco_get_fixtures',{dataMode:'live',...extra});
   const list=i=>as(i,"select public.eco_list_fixture_history(0,0,'',0)").then(JSON.parse);
   const assign={action:'assign',requestId:randomUUID(),enquiryId:enquiry.id,expectedRevision:0,
    supplierTraderId:users[2],date:'2026-10-20',eta:'2026-10-21',etaEnd:'2026-10-25',etaKind:'range',etaReviewed:false};
   const options=await read(1,{options:true});
   assert.deepEqual(options.traders.map(item=>item.id),[users[2]]);
   assert.ok(options.accounts.some(account=>account.id==='sg'));
   assert.equal(options.accounts.some(account=>account.id==='CREDIT'),false);
   await assert.rejects(write(2,assign),/Enquiry not found/);
   await assert.rejects(write(1,{...assign,supplierTraderId:users[3]}),/active SPC supplier trader/);
   await assert.rejects(write(1,{...assign,etaEnd:'2026-10-19'}),/Invalid ETA range/);
   const booking=await write(1,assign);
   assert.equal(booking.status,'pending');
   const supplierBoard = JSON.parse(await as(2,'select public.eco_read_supplier_board()'));
   const assignedItem = supplierBoard.items.find(item=>item.id===enquiry.id);
   assert.equal(assignedItem.status,'stem');
   assert.deepEqual(await vesselHistory(2),{peers:[],stems:[],losses:[]});
   assert.equal(assignedItem.canReply,false);
   assert.deepEqual(await write(1,assign),booking);
   assert.equal((await get(1)).items[0].fixture.id,booking.id);
   for (const i of [0,1,2]) {
     assert.equal((await get(i,{scope:'workbench'})).items.some(item=>item.id===enquiry.id),false);
   }
   assert.equal((await read(1,{id:booking.id})).enquiryId,enquiry.id);
   assert.equal((await read(2,{id:booking.id})).enquiryId,undefined);
   assert.deepEqual((await get(2,{scope:'singapore'})).items,[]);
   assert.equal((await list(2)).items[0].vlsfo,'100-200');
   assert.deepEqual(await list(3),{total:0,items:[]});
   await assert.rejects(read(3,{id:booking.id}),/Fixture not found/);
   const revised=await write(1,{...assign,requestId:randomUUID(),expectedRevision:1,eta:'2026-10-22'});
   assert.equal(revised.id,booking.id);
   assert.equal(revised.revision,2);
   const line={grade:'VLSFO',quantity:500,supplierId:supplierA,accountId:'sg',buyPrice:510};
   const confirm={action:'confirm',requestId:randomUUID(),id:booking.id,expectedRevision:2,
     lines:[line,{...line,quantity:250,supplierId:supplierB,accountId:'hk',buyPrice:490}],quantityReviewed:false};
   await assert.rejects(write(1,confirm),/SPC trader or administrator required/);
   await assert.rejects(write(2,{...confirm,expectedRevision:1}),/revision conflict/);
   await assert.rejects(write(2,{...confirm,lines:[line,{...line,quantity:'100-200'}]}),/agreed quantity/);
   await assert.rejects(write(2,{...confirm,lines:[{...line,accountId:'UNKNOWN'}]}),/office account/);
   await assert.rejects(write(2,{...confirm,lines:[{...line,accountId:'CREDIT'}]}),/office account/);
   await assert.rejects(write(2,{...confirm,lines:[{...line,quantity:10}]}),/unusually/);
   await query(`update eco_private.suppliers set closed_at=now() where id=${lit(supplierB)}`);
   await assert.rejects(write(2,confirm),/active Singapore supplier/);
   assert.equal(await query('select count(*) from eco_private.fixture_supply_lines'),'0');
   await query(`update eco_private.suppliers set closed_at=null where id=${lit(supplierB)}`);
   const [saved,retry]=await Promise.all([write(2,confirm),write(2,confirm)]);
   assert.deepEqual(saved,retry);
   assert.equal(saved.status,'confirmed');
   assert.equal(saved.canConfirm,false);
   assert.deepEqual(saved.lines.map(item=>[item.quantity,item.supplier,item.buyPrice,item.accountId,item.account]),
     [[500,'SYNTHETIC A',510,'sg','Singapore'],[250,'SYNTHETIC B',490,'hk','Hong Kong']]);
   const linked = JSON.parse(await as(1, "select public.eco_supplier_fixtures('port-singapore',"+lit(supplierA)+")"));
   assert.deepEqual(linked.map(item=>[item.id,item.lines.map(line=>line.price)]),[[booking.id,[510]]]);
   assert.equal((await list(1)).items[0].vlsfo,'750');
   assert.deepEqual((await vesselHistory(1)).stems,[{date:assign.date,nameOnly:false,suppliers:['SYNTHETIC A','SYNTHETIC B']}]);
   assert.deepEqual((await vesselHistory(3)).stems,[]);
   assert.equal((await list(1)).items[0].price,null);
   assert.equal((await read(1,{id:booking.id})).confirmedAt,saved.confirmedAt);
   assert.equal((await get(1)).items[0].fixture.status,'confirmed');
   await assert.rejects(write(1,{...assign,expectedRevision:saved.revision,requestId:randomUUID()}),/revision conflict/);
   assert.equal(await query('select count(*) from eco_private.fixture_supply_lines'),'2');
   const cancel={action:'cancel',requestId:randomUUID(),id:booking.id,expectedRevision:saved.revision,reason:'Fixture withdrawn'};
   assert.equal((await read(0,{id:booking.id})).canCancel,true);
   assert.equal((await read(1,{id:booking.id})).canCancel,false);
   assert.equal((await read(2,{id:booking.id})).canCancel,true);
   await assert.rejects(write(1,cancel),/cancellation is unavailable/);
   await assert.rejects(write(2,{...cancel,reason:' '}),/Invalid input/);
   await assert.rejects(write(2,{...cancel,reason:'\t\n'}),/Cancellation reason is required/);
   const cancelled=await write(2,cancel);
   assert.equal(cancelled.cancelled,true);
   assert.equal(cancelled.canCancel,false);
   assert.equal(cancelled.cancellation.reason,'Fixture withdrawn');
   assert.deepEqual((await vesselHistory(1)).stems,[]);
   assert.deepEqual(cancelled.lines,saved.lines);
   assert.deepEqual(await write(2,cancel),cancelled);
   assert.equal((await list(1)).items[0].cancelled,true);
   assert.equal((await get(1)).items[0].fixture.cancelled,true);
   await assert.rejects(write(2,{...confirm,expectedRevision:cancelled.revision,requestId:randomUUID()}),/revision conflict/);
   const pendingEnquiry=(await mutate(1,payload({action:'confirm'}))).item;
   const pending=await write(1,{...assign,enquiryId:pendingEnquiry.id,requestId:randomUUID()});
   const cancelPending={...cancel,id:pending.id,expectedRevision:pending.revision,requestId:randomUUID()};
   await assert.rejects(write(0,cancelPending),/cancellation is unavailable/);
   await assert.rejects(write(2,cancelPending),/cancellation is unavailable/);
   assert.equal((await write(1,cancelPending)).cancelled,true);
   await assert.rejects(write(1,{...assign,enquiryId:pendingEnquiry.id,expectedRevision:2,requestId:randomUUID()}),/revision conflict/);
   const newEnquiry = (await mutate(1,payload({action:'confirm'}))).item;
   const draft = await write(1,{...assign,enquiryId:newEnquiry.id,requestId:randomUUID()});
   const editor = i => as(i,`select public.eco_get_fixture_editor(${lit(draft.id)})`).then(JSON.parse);
   const edit = (i,body) => call(i,'eco_mutate_fixture_register',{dataMode:'live',id:draft.id,requestId:randomUUID(),...body});
   const change = (i,body) => call(i,'eco_change_fixture_cancellation',{dataMode:'live',id:draft.id,requestId:randomUUID(),...body});
   const cancelDraft = {action:'cancel',expectedRevision:draft.revision,requestId:randomUUID()};
   await assert.rejects(change(0,cancelDraft),/cancellation is unavailable/);
   const [cancelledDraft, retryDraft] = await Promise.all([change(1,cancelDraft),change(1,cancelDraft)]);
   assert.deepEqual(cancelledDraft,retryDraft);
   assert.equal(cancelledDraft.assignment.cancelled,true);
   assert.equal(await query(`select cancellation_reason is null from eco_private.fixture_bookings where id=${lit(draft.id)}`),'t');
   assert.equal((await read(1,{id:draft.id})).cancellation.reason,'');
   await assert.rejects(change(1,{action:'reinstate',expectedRevision:draft.revision}),/Fixture changed/);
   assert.equal((await change(1,{action:'reinstate',expectedRevision:cancelledDraft.assignment.revision})).assignment.cancelled,false);
   const before = await editor(2);
   assert.equal(before.canConfirm,true);
   assert.deepEqual(before.suppliers.filter(s=>[supplierA,supplierB].includes(s.id)),
     [{id:supplierA,name:'SYNTHETIC A'},{id:supplierB,name:'SYNTHETIC B'}]);
   assert.equal(before.canCancel,false);
   await assert.rejects(editor(1),/editing is unavailable/);
   const fields = {...before.fields,etaEnd:'2026-10-26',lines:[{grade:'VLSFO',quantity:'25',supplierId:supplierA,accountId:'sg',price:'510',barging:'1,500',cancelled:false}]};
   const saveDraft = {action:'update',version:before.version,fields,quantityReviewed:false};
   await edit(0,saveDraft);
   const draftEditor = await editor(2);
   assert.equal(draftEditor.item.status,'pending');
   assert.deepEqual(draftEditor.fields,fields);
   const complete = {...saveDraft,action:'complete',version:draftEditor.version};
   assert.equal((await editor(0)).canConfirm,true);
   await assert.rejects(edit(1,complete),/editing is unavailable/);
   await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[3])}`);
   const other=await editor(3);
   assert.equal(other.canConfirm,true);
   assert.equal(other.item.canDelete,false);
   assert.equal((await read(3,{id:draft.id})).canConfirm,true);
   assert.ok((await list(3)).items.some(row=>row.id===draft.id && row.canEdit));
   await assert.rejects(edit(3,{action:'delete',version:other.version}),/deletion or recovery is unavailable/);
   for (const patch of [{supplierId:''},{accountId:''},{price:''},{price:'0'},{quantity:'10-20'}]) {
    await assert.rejects(edit(2,{...complete,quantityReviewed:true,
      fields:{...fields,lines:[{...fields.lines[0],...patch}]}}),/agreed/);
   }
   await assert.rejects(edit(2,complete),/Review unusually/);
   assert.equal((await read(2,{id:draft.id})).lines.length,0);
   await edit(0,{...complete,quantityReviewed:true});
   assert.equal((await editor(3)).canCancel,false);
   await assert.rejects(change(3,{action:'cancel',version:(await editor(3)).version}),/cancellation is unavailable/);
   await assert.rejects(edit(3,{...complete,quantityReviewed:true}),/Fixture changed/);
   await query(`update eco_private.users set is_spc_trader=false where id=${lit(users[3])}`);
   await assert.rejects(editor(3),/editing is unavailable/);
   let finished = await editor(2);
   assert.equal(finished.item.status,'confirmed');
   assert.equal(await query(`select confirmed_by from eco_private.fixture_bookings where id=${lit(draft.id)}`),users[0]);
   assert.equal(await query(`select supplier_trader_id from eco_private.fixture_bookings where id=${lit(draft.id)}`),users[2]);
   assert.equal(finished.item.vlsfo,'25');
   assert.equal((await read(1,{id:draft.id})).lines[0].barging,'1,500');
   await change(2,{action:'cancel',version:finished.version});
   const canceledEditor = await editor(2);
   assert.equal(canceledEditor.canCancel,false);
   assert.equal(canceledEditor.canReinstate,true);
   assert.equal(canceledEditor.item.cancellation.reason,null);
   await assert.rejects(change(1,{action:'reinstate',expectedRevision:cancelledDraft.assignment.revision+3}),/cancellation is unavailable/);
   await change(0,{action:'reinstate',version:canceledEditor.version});
   finished = await editor(2);
   assert.equal(finished.item.cancelled,false);
   assert.deepEqual(finished.fields.lines,canceledEditor.fields.lines);
   await edit(2,{action:'delete',version:finished.version});
   await assert.rejects(read(1,{id:draft.id}),/Fixture not found/);
   const boardItem = async () => JSON.parse(await as(2,'select public.eco_read_supplier_board()')).items.find(item=>item.id===newEnquiry.id);
   assert.equal(await boardItem(),undefined);
   await assert.rejects(editor(2),/editing is unavailable/);
   await assert.rejects(edit(2,{action:'restore',version:(await editor(0)).version}),/editing is unavailable/);
   await edit(0,{action:'restore',version:(await editor(0)).version});
   assert.equal((await boardItem()).status,'stem');
   assert.equal((await read(1,{id:draft.id})).lines[0].quantity,25);
   const handoff = await write(1,{...assign,enquiryId:(await mutate(1,payload({action:'confirm'}))).item.id,requestId:randomUUID()});
   await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[3])}`);
   const handoffEditor = async () => JSON.parse(await as(3,`select public.eco_get_fixture_editor(${lit(handoff.id)})`));
   const sharedEditor = await handoffEditor();
   const sharedChange = {dataMode:'live',id:handoff.id,action:'complete',version:sharedEditor.version,quantityReviewed:true,
     fields:{...fields,lines:[{...fields.lines[0],barging:''}]}};
   await call(3,'eco_mutate_fixture_register',{...sharedChange,requestId:randomUUID()});
   const recorded = await handoffEditor();
   assert.equal(recorded.item.status,'confirmed');
   assert.equal(recorded.fields.lines[0].barging,'');
   assert.equal(await query(`select confirmed_by from eco_private.fixture_bookings where id=${lit(handoff.id)}`),users[3]);
   await call(3,'eco_mutate_fixture_register',{...sharedChange,requestId:randomUUID(),action:'update',version:recorded.version,
     fields:{...fields,lines:[{...fields.lines[0],barging:'0'}]}});
   assert.equal((await handoffEditor()).fields.lines[0].barging,'0');
   await assert.rejects(query(`update eco_private.fixture_bookings set confirmed_by=null where id=${lit(handoff.id)}`),/fixture_confirmation_actor/);
   for(const table of ['fixture_bookings','fixture_supply_lines']) {
    assert.equal(await query(`select relrowsecurity from pg_class where oid='eco_private.${table}'::regclass`),'t');
    await assert.rejects(as(2,`select * from eco_private.${table}`),/permission denied/);
   }
  });
  await t.test('only live administrators can search for held imported lines until publication', async () => {
   await seed();
   const holds = 'eco_private.fixture_import_holds';
   const workbook = 'fixture_review_workbook';
   const payload = {year:0,month:0,search:'missing record',page:0,view:'register'};
   const register = (actor, filters = {}) => call(actor,'eco_list_fixture_register',{...payload,...filters});
   await query(`insert into ${holds} (source_workbook,source_tab,source_row,fixture_date,vessel,eta,missing_field,grade,source_evidence)
    values ('${workbook}',1,2,'2025-05-13','SYNTHETIC HOLD ALPHA','2025-05-15','supplier',null,'{"private":"SYNTHETIC AUDIT"}'),
           ('${workbook}',1,3,'2026-01-25','SYNTHETIC HOLD BETA',null,'quantity','VLSFO','{}')`);
   for (const role of ['anon','authenticated','service_role']) {
    await assert.rejects(query(`set role ${role};select * from ${holds}`),/permission denied/);
   }
   const found = await register(0);
   assert.equal(found.total,2);
   assert.deepEqual((await register(0,{search:'',missing:true})).items,found.items);
   assert.deepEqual(found.items.map(item=>[item.vessel,item.reviewHold]),[
    ['SYNTHETIC HOLD BETA',{field:'quantity',grade:'VLSFO',workbook,tab:1,row:3}],
    ['SYNTHETIC HOLD ALPHA',{field:'supplier',workbook,tab:1,row:2}],
   ]);
   assert.doesNotMatch(JSON.stringify(found),/SYNTHETIC AUDIT|source_evidence|canEdit|supplierTraderId|buyerTraderId/);
   assert.equal((await register(0,{year:2025,month:5,search:'hold alpha'})).items[0].reviewHold.row,2);
   for(const filter of [{search:''},{search:'\t'},{year:2027},{month:6},{deleted:true},
    {supplierOffice:'SG'},{buyerTrader:users[1]},{view:undefined}]) {
    assert.equal((await register(0,filter)).total,0);
   }
   assert.deepEqual((await register(0,{page:1})).items,[]);
   for (const actor of [1,2]) {
    assert.equal((await register(actor)).total,0);
    await assert.rejects(register(actor,{search:'',missing:true}),/Access denied/);
   }
   await assert.rejects(register(0,{deleted:true,missing:true}),/Invalid fixture filters/);
   const supplier = randomUUID();
   await query(`insert into eco_private.suppliers (id,source_key,record) values
     (${lit(supplier)},'synthetic-hold-publication','{"countryCode":"SG","legalName":"Synthetic Hold Supplier","shortName":"SYNTHETIC"}');
     insert into eco_private.fixture_history(fixture_date,supplier_trader_id,buyer_trader_id,supplier_id,vessel,vlsfo,account,
       source_workbook,source_tab,source_row,source_digest,source_labels)
     values ('2025-05-13',${lit(users[2])},${lit(users[1])},${lit(supplier)},'SYNTHETIC HOLD ALPHA','150','HONG KONG',
       '${workbook}',1,2,repeat('a',64),'{"ownerReview":{"price":{"status":"missing"}}}')`);
   const afterPublication=await register(0,{search:'hold alpha'});
   assert.equal(afterPublication.total,1);
   assert.equal(afterPublication.items[0].vlsfo,'150');
   assert.equal(afterPublication.items[0].reviewHold,undefined);
   assert.equal(afterPublication.items[0].missingBuyPrice,true);
   assert.equal((await register(0,{search:'missing record buy price'})).items[0].id,afterPublication.items[0].id);
   assert.equal((await register(1,{search:'hold alpha'})).items[0].missingBuyPrice,undefined);
   assert.equal((await register(1,{search:'missing record buy price'})).total,0);
   const fixtureId=afterPublication.items[0].id;
   const countsInStatistics = () => query(`select include_in_statistics
     from eco_private.users u cross join lateral eco_private.fixture_register_with_review(u) r
     where u.id=${lit(users[0])} and r.id=${lit(fixtureId)}`);
   assert.equal(await countsInStatistics(),'f');
   const editor=JSON.parse(await as(0,`select public.eco_get_fixture_editor(${lit(fixtureId)})`));
   await call(0,'eco_mutate_fixture_register',{dataMode:'live',id:fixtureId,action:'update',requestId:randomUUID(),
    version:editor.version,quantityReviewed:true,fields:{...editor.fields,lines:editor.fields.lines.map(line=>({...line,price:'501'}))}});
   assert.equal((await register(0)).total,1);
   assert.equal((await register(0,{search:'hold alpha'})).items[0].missingBuyPrice,undefined);
   assert.equal(await countsInStatistics(),'t');
   await query(`update ${holds} set related_fixture_id=${lit(fixtureId)} where source_row=3`);
   assert.equal(await countsInStatistics(),'f');
   await query(`insert into eco_private.fixture_history(fixture_date,supplier_trader_id,buyer_trader_id,supplier_id,
     vessel,vlsfo,price,source_workbook,source_tab,source_row,source_digest,source_labels)
     values ('2026-01-25',${lit(users[2])},${lit(users[1])},${lit(supplier)},'SYNTHETIC HOLD BETA','155','501',
       '${workbook}',1,3,repeat('b',64),'{}')`);
   assert.equal(await countsInStatistics(),'t');
   assert.deepEqual((await vesselHistory(0,{vessel:'synthetic hold beta'})).stems,
     [{date:'2026-01-25',nameOnly:true,suppliers:['SYNTHETIC']}]);
   assert.deepEqual((await vesselHistory(0,{vessel:'SYNTHETIC HOLD'})).stems,[]);
   await query("update eco_private.fixture_history set imo='1234567' where vessel='SYNTHETIC HOLD BETA'");
   assert.deepEqual((await vesselHistory(0,{vessel:'SYNTHETIC HOLD BETA'})).stems,[]);
   assert.deepEqual((await vesselHistory(0,{imo:'1234567',vessel:'NEW NAME'})).stems,
     [{date:'2026-01-25',nameOnly:false,suppliers:['SYNTHETIC']}]);
   assert.equal((await register(0,{search:'',missing:true})).total,0);
   assert.equal(await query(`select count(*) from ${holds}`),'2');
  });
  await t.test('port price history and statistics use eligible supply lines and distinct bookings', async () => {
   await seed();
   const supplier = randomUUID(), closed = randomUUID(), tokyo = randomUUID(), group = randomUUID();
   const port = "eco_private.supplier_port('port-singapore')";
   const reports = (actor, mode, portId = 'port-singapore', search = '', page = 0) =>
    as(actor, 'select public.eco_read_port_fixtures(' + [lit(mode),lit(portId),lit(search),page].join(',') + ')').then(JSON.parse);
   const history = 'eco_private.fixture_history';
   const row = (i, vessel, grade, quantity, price, supplierId = supplier, grouping = null, source = {}) =>
    "insert into " + history + "(fixture_date,supplier_trader_id,buyer_trader_id,supplier_id,vessel," + grade + ",price,booking_group_id,source_workbook,source_tab,source_row,source_digest,source_labels) values (" +
    [lit('2026-11-10'),lit(users[2]),lit(users[1]),lit(supplierId),lit(vessel),lit(quantity),price === null ? 'null' : lit(price),grouping ? lit(grouping) : 'null',lit('fixture_port_workbook'),1,i,lit(String(i).padStart(64,'0')),json({buyerOffice:'GENOA',...source})].join(',') + ')';
   await query("insert into eco_private.suppliers(id,source_key,record,closed_at) values " + [
    [supplier,'report-supplier','Singapore','SG',false],
    [closed,'report-closed','Singapore','SG',true],
    [tokyo,'report-tokyo','Tokyo','JP',false],
   ].map(([id,key,portName,countryCode,isClosed])=>'('+[lit(id),lit(key),json({countryCode,portName,legalName:key,shortName:key}),isClosed?'now()':'null'].join(',')+')').join(','));
   await query([
    row(10,'REPORT MULTILINE','hsfo','75–125','$610.25',supplier,group),
    row(11,'REPORT MULTILINE','lsmgo','25','1.37 / liter',supplier,group),
    row(12,'REPORT MISSING','hsfo','1300',null,supplier,null,{ownerReview:{price:{status:'missing'}}}),
    row(13,'REPORT HELD','lsmgo','1500','530'),
    row(14,'REPORT CANCELLED','vlsfo','1700','540'),
    row(15,'REPORT TOKYO','lsmgo','2000','550',tokyo),
    row(16,'REPORT CLOSED','vlsfo','55','560.25/MT',closed),
   ].join(';'));
   await query("insert into eco_private.fixture_import_holds(source_workbook,source_tab,source_row,fixture_date,vessel,missing_field,related_fixture_id,source_evidence) " +
    "select 'fixture_port_workbook',1,17,fixture_date,vessel,'quantity',id,'{}' from " + history + " where source_row=13;" +
    "insert into eco_private.fixture_history_source_reviews(fixture_id,source_modified_at,cancelled,source_evidence) " +
    "select id,now(),true,'{}' from " + history + " where source_row=14");
   const fixtures = (id,actor=1) => as(actor, "select public.eco_supplier_fixtures('port-singapore',"+(id?lit(id):'null')+")").then(JSON.parse);
   const counts = await fixtures(null);
   const linked = await fixtures(supplier);
   assert.equal(counts[supplier],linked.length);
   assert.equal(counts[closed],1);
   assert.equal(counts[tokyo],undefined);
   assert.deepEqual(await fixtures(tokyo),[]);
   assert.deepEqual(await fixtures(supplier,0),linked);
   const grouped = linked.find(item=>item.vessel==='REPORT MULTILINE');
   assert.equal(grouped.lines.length,2);
   assert.equal(grouped.lines.find(line=>line.grade==='LSMGO').recordedPrice,'1.37 / liter');
   assert.ok(!linked.some(item=>['REPORT CLOSED','REPORT HELD','REPORT CANCELLED'].includes(item.vessel)));
   await assert.rejects(query("set role anon; select public.eco_supplier_fixtures('port-singapore',null)"),/permission denied/);
   const prices = await reports(0,'prices');
   assert.equal(prices.total,3);
   assert.equal(prices.pageSize,50);
   assert.deepEqual(prices.items.filter(item=>item.recordedPrice).map(item=>item.recordedPrice).sort(),['1.37 / liter','560.25/MT']);
   assert.equal((await reports(0,'prices','port-singapore','liter')).total,1);
   assert.equal((await reports(0,'prices','port-singapore','10 nov 2026 610.25')).items[0].price,610.25);
   assert.equal((await reports(0,'prices','port-singapore','multiline')).total,2);
   assert.deepEqual((await reports(0,'prices','port-singapore','',1)).items,[]);
   assert.deepEqual((await reports(0,'prices','port-tokyo')).items.map(item=>item.vessel),['REPORT TOKYO']);
   assert.equal((await reports(1,'prices')).total,3);
   assert.equal((await reports(2,'prices')).total,3);
   for (const actor of [1,3]) {
    assert.deepEqual(await reports(actor,'prices'),await reports(0,'prices'));
    assert.deepEqual(await reports(actor,'ranking'),await reports(0,'ranking'));
    assert.deepEqual(await reports(actor,'statistics'),await reports(0,'statistics'));
   }
   const report = JSON.parse(await query("select eco_private.spc_port_statistics(u,"+port+",'2026-11-25') from eco_private.users u where u.id="+lit(users[0])));
   const stat = async (id,through) => JSON.parse(await query("select eco_private.supplier_statistics(u,"+port+","+lit(id)+","+lit(through)+") from eco_private.users u where u.id="+lit(users[0])));
   const sample=await stat(supplier,'2026-11-25');
   assert.equal(sample.monthly[10].current,125);
   assert.equal(sample.stems[10].current,1);
   assert.equal(sample.stems.length,12);
   assert.equal(sample.estimated,true);
   assert.equal(sample.cancelled,1);
   assert.deepEqual([sample.totalStems,sample.totalVolume,sample.stemRank,sample.volumeRank,sample.suppliers],[1,125,1,1,2]);
   const other=await stat(closed,'2026-11-25');
   assert.deepEqual([other.stemRank,other.volumeRank],[1,2]);
   const later=await stat(supplier,'2027-03-01');
   assert.equal(later.stems[10].previous,1);
   assert.deepEqual([later.totalStems,later.stemRank,later.volumeRank],[0,null,null]);
   const liveStats="select public.eco_supplier_statistics('port-singapore',"+lit(supplier)+")";
   assert.deepEqual(JSON.parse(await as(1,liveStats)),JSON.parse(await as(0,liveStats)));
   await assert.rejects(query('set role anon; '+liveStats),/permission denied/);
   await assert.rejects(stat(tokyo,'2026-11-25'),/Invalid supplier or port/);
   assert.equal(report.monthly[10].current,180);
   assert.equal(report.estimated,true);
   assert.equal(report.cancelled,1);
   assert.equal(report.enquiries,0);
   assert.deepEqual(report.byBuyerOffice,[]);
   assert.deepEqual(report.volumeBySupplier,[{label:'report-supplier',value:125},{label:'report-closed',value:55}]);
   assert.deepEqual(report.fixturesByOffice,[{label:'GENOA',value:2}]);
   assert.equal(report.fixturesBySupplier[0].value,1);
   assert.equal(report.bySupplierTrader[0].value,2);
   assert.equal((await reports(0,'ranking')).items.some(item=>item.id===closed),false);
   assert.equal((await reports(3,'ranking')).personal,false);
   await assert.rejects(reports(0,'statistics','port-tokyo'),/Invalid port fixture report/);
   await assert.rejects(query("set role anon; select public.eco_read_port_fixtures('prices','port-singapore','',0)"),/permission denied/);
   // More than one page of live prices must leave older unit-bearing imports searchable.
   const sourceId = (await mutate(1,payload({action:'confirm'}))).item.id;
   await query(`
    with copies as (
      insert into eco_private.commercial_enquiries
        (id,owner_id,owner_name,revision,status,source,reviewed,port,created_at,updated_at,confirmed_at)
      select gen_random_uuid(),e.owner_id,e.owner_name,1,'confirmed',e.source,e.reviewed,e.port,now(),now(),now()
      from generate_series(1,51) n cross join eco_private.commercial_enquiries e where e.id=${lit(sourceId)}
      returning id,owner_id
    ), bookings as (
      insert into eco_private.fixture_bookings(enquiry_id,buyer_trader_id,supplier_trader_id,buyer_office,supplier_office,
        fixture_date,eta,eta_kind,eta_reviewed,confirmed_at,confirmed_by,vessel_override)
      select id,owner_id,${lit(users[2])},'Hong Kong','Singapore','2026-12-15','2026-12-18','date',true,now(),${lit(users[2])},'NEW PRICE'
      from copies returning id
    )
    insert into eco_private.fixture_supply_lines(fixture_id,line_number,grade,supplier_id,account_id,account_name,quantity,buy_price)
    select id,1,'VLSFO',${lit(supplier)},'hk','Hong Kong',150,570.25 from bookings`);
   const latest = await reports(1,'prices');
   assert.equal(latest.total,54);
   assert.equal(latest.items.length,50);
   assert.ok(latest.items.every(row=>row.vessel==='NEW PRICE' && row.price===570.25));
   const next = await reports(1,'prices','port-singapore','',1);
   assert.equal(new Set([...latest.items,...next.items].map(row=>row.id)).size,54);
   assert.equal((await reports(1,'prices','port-singapore','MULTILINE liter')).items[0].recordedPrice,'1.37 / liter');
  });
  await t.test('fixture history links canonical records and limits reads to authorised live members', async () => {
   await seed();
   const supplier = randomUUID();
   const table = 'eco_private.fixture_history';
   const workbook = 'fixture_test_workbook';
   const insert = (row, seller, buyer, date = '2025-09-08', supplierId = supplier, digest = String(row).padStart(64, '0')) =>
    `insert into ${table} (fixture_date,supplier_trader_id,buyer_trader_id,supplier_id,vessel,vlsfo,
      source_workbook,source_tab,source_row,source_digest,source_labels)
     values (${lit(date)},${lit(seller)},${lit(buyer)},${lit(supplierId)},'SYNTHETIC SHIP','100–200',
      ${lit(workbook)},1,${row},${lit(digest)},'{"supplier":"OLD PROVIDER LABEL","supplierOffice":"SINGAPORE","buyerOffice":"GENOA"}')`;
   const list = (i, args = "0,0,'',0") => as(i, `select public.eco_list_fixture_history(${args})`).then(JSON.parse);
   await query(`insert into eco_private.suppliers (id,source_key,record) values (${lit(supplier)},'fixture-supplier',
    '{"countryCode":"SG","legalName":"Synthetic Supplier Limited","shortName":"SYNTHETIC SUPPLIER"}')`);
   await query(`${insert(2, users[1], users[2])};${insert(3, users[2], users[1], '2026-06-09')};${insert(4, users[2], users[0])}`);
   await assert.rejects(query(insert(2, users[1], users[2])), /duplicate key/);
   await assert.rejects(query(insert(5, users[1], users[2], '2024-12-31')), /check constraint/);
   await assert.rejects(query(insert(5, users[1], users[2], '2025-09-08', randomUUID())), /foreign key/);
   await assert.rejects(query(insert(5, users[1], randomUUID())), /foreign key/);
   for (const role of ['anon', 'authenticated', 'service_role'])
    await assert.rejects(query(`set role ${role}; select * from ${table}`), /permission denied/);
   for (const role of ['anon', 'service_role'])
    await assert.rejects(query(`set role ${role}; select public.eco_list_fixture_history(0,0,'',0)`), /permission denied/);
   const page = await list(1);
   assert.equal(page.total, 2);
   assert.deepEqual(page.items.map(item => item.date), ['2026-06-09', '2025-09-08']);
   assert.equal(page.items[0].supplier, 'SYNTHETIC SUPPLIER');
   assert.equal(page.items[0].supplierId, supplier);
   assert.equal(page.items[0].buyerOffice, 'GENOA');
   assert.equal(page.items[0].vlsfo, '100–200');
   assert.equal(page.items[0].imo, null);
   assert.doesNotMatch(JSON.stringify(page), /OLD PROVIDER LABEL|fixture_test_workbook|sourceDigest|sourceRow/);
   for (const i of [0, 2]) assert.equal((await list(i)).total, 3);
   assert.deepEqual(await list(3), { total: 0, items: [] });
   assert.equal((await list(1, "2025,9,'ship old provider',0")).total, 1);
   assert.equal((await list(1, "2025,9,'%',0")).total, 0);
   assert.deepEqual(await list(1, "0,0,'',1"), { total: 2, items: [] });
   await assert.rejects(list(1, "2100,0,'',0"), /Invalid fixture filters/);
   const reviews = 'eco_private.fixture_history_source_reviews';
   await query(`insert into ${reviews} (fixture_id,cancelled,vessel,vlsfo,source_modified_at,source_evidence)
     select id,false,'REPLACEMENT SHIP','150',now(),'{"original":"SYNTHETIC SOURCE REVIEW"}'::jsonb from ${table} where source_row=3
     union all select id,true,null,null,now(),'{}'::jsonb from ${table} where source_row=2`);
   const amended = (await list(1, "0,0,'replacement ship',0")).items[0];
   assert.equal(amended.vessel, 'REPLACEMENT SHIP');
   assert.equal(amended.vlsfo, '150');
   assert.equal(amended.cancelled, false);
   const cancelled = (await list(1, "2025,9,'synthetic ship',0")).items[0];
   assert.equal(cancelled.cancelled, true);
   assert.equal(cancelled.vlsfo, '100–200');
   await query(`update ${reviews} set vlsfo=null,removed_grades=array['VLSFO'],lsmgo='150',barging='1,500'
     where fixture_id=(select id from ${table} where source_row=3)`);
   const regraded = (await list(1, "0,0,'replacement ship',0")).items[0];
   assert.deepEqual([regraded.vlsfo,regraded.lsmgo,regraded.barging],[null,'150','1,500']);
   assert.equal(await query(`select vessel || ' ' || vlsfo from ${table} where source_row=3`), 'SYNTHETIC SHIP 100–200');
   assert.doesNotMatch(JSON.stringify(await list(1)), /SYNTHETIC SOURCE REVIEW|source_evidence/);
   await assert.rejects(as(1, `select * from ${reviews}`), /permission denied/);
   const group = randomUUID();
   await query(`${insert(5, users[1], users[2])};${insert(6, users[1], users[2])};
     update ${table} set booking_group_id=${lit(group)},vessel='SYNTHETIC GROUP',price='110' where source_row=5;
     update ${table} set booking_group_id=${lit(group)},vessel='SYNTHETIC GROUP',vlsfo=null,lsmgo='40–50',price='120' where source_row=6;`);
   const split = await list(1, "0,0,'synthetic group',0");
   assert.equal(split.total,1);
   assert.equal(split.items[0].id,group);
   assert.equal(split.items[0].vlsfo,'100–200');
   assert.equal(split.items[0].lsmgo,'40–50');
   assert.deepEqual(split.items[0].supplyRows.map(row=>[row.vlsfo,row.lsmgo,row.price]),[['100–200',null,'110'],[null,'40–50','120']]);
   const editor = i => as(i,`select public.eco_get_fixture_editor(${lit(group)})`).then(JSON.parse);
   const edit = (i,body) => call(i,'eco_mutate_fixture_register',{dataMode:'live',id:group,requestId:randomUUID(),...body});
   const firstEdit = await editor(1);
   assert.equal(firstEdit.item.canEdit,true);
   assert.deepEqual(firstEdit.fields.lines.map(line=>[line.grade,line.quantity,line.price]),[['VLSFO','100–200','110'],['LSMGO','40–50','120']]);
   assert.equal((await editor(2)).item.canDelete,false);
   assert.equal((await editor(2)).canCancel,false);
   await assert.rejects(editor(3),/editing is unavailable/);
   assert.equal((await editor(0)).item.id,group);
   const changed = {action:'update',version:firstEdit.version,requestId:randomUUID(),quantityReviewed:false,fields:{...firstEdit.fields,
     imo:'9876543',eta:'2025-09-09',etaEnd:'2025-09-10',etaKind:'range',lines:firstEdit.fields.lines.map(line=>({...line,price:'130'}))}};
   await assert.rejects(edit(3,changed),/editing is unavailable/);
   await assert.rejects(edit(2,{action:'delete',version:firstEdit.version}),/deletion or recovery is unavailable/);
   await assert.rejects(edit(1,{...changed,fields:{...changed.fields,etaEnd:'2025-09-08'}}),/Invalid ETA range/);
   assert.deepEqual(await Promise.all([edit(2,changed),edit(2,changed)]),[{id:group},{id:group}]);
   const revised = await editor(1);
   assert.deepEqual([revised.item.imo,revised.item.etaEnd,revised.fields.lines[0].price],['9876543','2025-09-10','130']);
   await assert.rejects(edit(1,{...changed,requestId:randomUUID()}),/Fixture changed/);
   assert.equal(await query(`select price from ${table} where source_row=5`),'110');
   await query(`insert into ${reviews}(fixture_id,cancelled,vlsfo,source_modified_at,source_evidence)
     select id,false,'175',now(),'{}' from ${table} where source_row=5`);
   const revisedSource = await editor(1);
   assert.equal(revisedSource.fields.imo,'9876543');
   assert.deepEqual(revisedSource.fields.lines.map(line=>[line.quantity,line.price]),[['175','110'],['40–50','120']]);
   assert.notEqual(revisedSource.version,revised.version);
   await edit(0,{action:'void',version:revisedSource.version,reason:'Synthetic withdrawal'});
   const withdrawn = await editor(1);
   assert.equal(withdrawn.item.cancellation.reason,'Synthetic withdrawal');
   await edit(1,{action:'delete',version:withdrawn.version});
   assert.equal((await list(1, "0,0,'synthetic group',0")).total,0);
   const removed = async i => call(i,'eco_list_fixture_register',{year:0,month:0,search:'synthetic group',page:0,deleted:true});
   assert.equal((await removed(0)).items[0].id,group);
   assert.equal((await removed(1)).total,0);
   await assert.rejects(editor(1),/editing is unavailable/);
   await assert.rejects(edit(1,{action:'restore',version:(await editor(0)).version}),/editing is unavailable/);
   assert.equal((await removed(2)).total,0);
   await edit(0,{action:'restore',version:(await editor(0)).version});
   assert.equal((await list(1, "0,0,'synthetic group',0")).items[0].cancelled,true);
   assert.equal(await query(`select count(*) from eco_private.administration_events where target_id=${lit(group)}`),'4');

   await query(Array.from({length:51},(_,i)=>insert(100+i,users[2],users[0],'2026-06-09')).join(';'));
   const queryRegister = (i,extra) => call(i,'eco_list_fixture_register',{year:0,month:0,search:'',page:0,...extra});
   const filtered = await queryRegister(2,{supplierTrader:users[2],supplierOffice:'SG',buyerTrader:users[0],buyerOffice:'IT',page:1});
   assert.equal(filtered.total,52);
   assert.equal(filtered.items.length,2);
   assert.ok(filtered.filters.buyer.some(trader=>trader.id===users[0] && trader.code==='IT'));
   assert.equal((await queryRegister(1,{buyerTrader:users[0]})).total,0);
   assert.equal((await queryRegister(1,{})).filters.buyer.some(trader=>trader.id===users[0]),false);
   await query(Array.from({length:50},(_,i)=>insert(200+i,users[2],users[0],'2026-06-09')).join(';'));
   await query(`update ${table} set source_labels=jsonb_set(source_labels,'{supplierOffice}','"GENOA"') where source_row%2=0;
     update eco_private.users set office_id='sg' where id=${lit(users[2])}`);
   const filters={supplierTrader:users[2],buyerTrader:users[0]};
   const compact=await queryRegister(2,{view:'register',...filters,supplierOffice:'SG',buyerOffice:'HK'});
   assert.equal(compact.total,102);
   assert.equal(compact.items.length,100);
   assert.ok(compact.items.every(item=>item.supplierTraderId===users[2] && item.buyerTraderId===users[0]));
   assert.deepEqual(compact.filters.supplier.filter(trader=>trader.id===users[2]).map(trader=>trader.code),['SG']);
   assert.deepEqual(compact.filters.buyer.filter(trader=>trader.id===users[0]).map(trader=>trader.code),['HK']);
   assert.equal((await queryRegister(2,{view:'register',...filters,supplierOffice:'IT'})).total,0);
   const last=await queryRegister(2,{view:'register',...filters,supplierOffice:'SG',page:1});
   assert.equal(last.items.length,2);
   assert.equal(new Set([...compact.items,...last.items].map(item=>item.id)).size,102);
   assert.ok(compact.items.every(item=>!('supplyRows' in item)&&!('price' in item)&&!('buyerTrader' in item)));
   for (const actor of [1,3]) {
    const crossOffice=await queryRegister(actor,{view:'register',...filters});
    assert.equal(crossOffice.total,102);
    assert.equal((await queryRegister(actor,{view:'register',...filters,search:'synthetic ship'})).total,102);
    assert.equal((await queryRegister(actor,{view:'register',...filters,search:'old provider label'})).total,0);
    assert.ok(crossOffice.items.every(row=>!row.canEdit && !('supplyRows' in row) && !('price' in row) && !('account' in row)));
    assert.equal((await queryRegister(actor,filters)).total,0, 'expanded records stay restricted');
   }
   for (const signature of ['fixture_register_rows(eco_private.users,uuid,boolean)','fixture_register_with_review(eco_private.users,boolean)']) {
    for (const role of ['anon','authenticated','service_role']) {
     assert.equal(await query(`select has_function_privilege('${role}','eco_private.${signature}','execute')`),'f');
    }
   }
   const legacyPage=await queryRegister(2,filters);
   assert.equal(legacyPage.items.length,50);
   assert.ok(legacyPage.filters.supplier.filter(trader=>trader.id===users[2]).length>1);
   const payloadSize = value => gzipSync(JSON.stringify(value)).length;
   t.diagnostic(`Compressed fixture list in the test dataset: ${payloadSize(legacyPage)} bytes at 50 rows and ${payloadSize(compact)} bytes at 100 rows`);
   await query(`insert into ${table}(fixture_date,supplier_trader_id,buyer_trader_id,supplier_id,vessel,vlsfo,
     source_workbook,source_tab,source_row,source_digest,source_labels)
     select '2026-06-09',${lit(users[2])},${lit(users[0])},${lit(supplier)},'SYNTHETIC LOAD','150',
       ${lit(workbook)},1,n,lpad(n::text,64,'0'),'{"supplierOffice":"SINGAPORE","buyerOffice":"GENOA"}'::jsonb
     from generate_series(300,1539) n`);
   const executionTimes = { legacy: [], compact: [] };
   for (let i=0;i<6;i++) for (const format of ['legacy','compact']) {
    const input = {year:0,month:0,search:'',page:0,...(format==='compact'?{view:'register'}:{})};
    const sql = `explain (analyze,timing off,format json) select public.eco_list_fixture_register(${json(input)})`;
    const milliseconds = JSON.parse(await as(2,sql))[0]['Execution Time'];
    if (i) executionTimes[format].push(milliseconds);
   }
   const median = values => values.sort((a,b)=>a-b)[2].toFixed(1);
   t.diagnostic(`Median fixture query at production scale: ${median(executionTimes.legacy)} ms at 50 rows, ${median(executionTimes.compact)} ms at 100 rows`);

   const crossedOut = cancelled.id;
   const loadCrossedOut = i => as(i,`select public.eco_get_fixture_editor(${lit(crossedOut)})`).then(JSON.parse);
   const extracted = await loadCrossedOut(1);
   assert.equal(extracted.canReinstate,true);
   const reinstate = {dataMode:'live',id:crossedOut,requestId:randomUUID(),action:'reinstate',version:extracted.version};
   await assert.rejects(call(2,'eco_change_fixture_cancellation',reinstate),/cancellation is unavailable/);
   await call(1,'eco_change_fixture_cancellation',reinstate);
   const reinstated = await loadCrossedOut(1);
   assert.equal(reinstated.item.cancelled,false);
   assert.equal(reinstated.item.sourceReinstated,true);
   assert.equal(await query(`select cancelled from ${reviews} where fixture_id=${lit(crossedOut)}`),'t');
   await query(`update ${reviews} set source_modified_at=now()+interval '1 minute' where fixture_id=${lit(crossedOut)}`);
   const reopened = await loadCrossedOut(1);
   assert.equal(reopened.item.cancelled,true);
   assert.notEqual(reopened.version,reinstated.version);
   await assert.rejects(call(1,'eco_change_fixture_cancellation',{...reinstate,requestId:randomUUID(),version:reinstated.version}),/Fixture changed/);
   await query(`update eco_private.suppliers set archived_at=now() where id=${lit(supplier)}`);
   assert.equal((await list(1, "0,0,'replacement ship',0")).items[0].supplierAvailable, false);
   await query(`insert into eco_private.revoked_sessions(session_id,user_id) values(${lit(sessions[1])},${lit(users[1])})`);
   await assert.rejects(list(1), /Unauthorized/);
  });
  await t.test('working draft edits, personal list and cancellation preserve immutable receipt and boundaries',async()=>{
    await seed();
    const input=payload({workingText:'INITIAL WORKING TEXT'});
    input.source.inboxId=inboxIds[1];
    const saved=(await mutate(1,input)).item;
    const revised=(await mutate(1,{...input,requestId:randomUUID(),expectedRevision:saved.revision,workingText:'UPDATED WORKING TEXT'})).item;
    assert.equal(revised.workingText,'UPDATED WORKING TEXT');
    assert.deepEqual(revised.source,saved.source);
    const confirm=(await mutate(1,payload({action:'confirm'}))).item;
    assert.equal((await get(1,{scope:'workbench'})).items.find(row=>row.id===confirm.id).ownerId,users[1]);
    assert.deepEqual((await get(2,{scope:'workbench'})).items,[]);
    assert.equal((await get(2,{scope:'workbench'})).items.some(row=>row.id===saved.id),false);
    assert.equal((await get(3,{scope:'workbench'})).items.some(row=>row.id===confirm.id),false);
    const cancel={id:saved.id,requestId:randomUUID(),dataMode:'live',action:'cancel',expectedRevision:revised.revision};
    await assert.rejects(mutate(0,cancel),/not found/);
    await assert.rejects(mutate(1,{...cancel,expectedRevision:saved.revision}),/revision conflict/);
    const closed=await mutate(1,cancel);
    assert.equal(closed.item.outcome,'cancelled');
    assert.deepEqual(await mutate(1,cancel),closed);
    assert.deepEqual((await get(1,{inboxId:inboxIds[1]})).item,closed.item);
    assert.equal((await call(1,'eco_list_enquiry_inbox',{dataMode:'live',limit:10})).items[0].enquiryId,saved.id);
    assert.equal((await get(1,{scope:'workbench'})).items.some(row=>row.id===saved.id),false);
    await assert.rejects(mutate(1,{...input,requestId:randomUUID(),action:'confirm',expectedRevision:closed.item.revision}),/revision conflict/);
  });

  await t.test('email batch: owned, complete, ordered and atomic with a single reserved WhatsApp message', async () => {
    await seed();
    const token='c'.repeat(64), batchId=randomUUID(), inbox=[randomUUID(),randomUUID(),randomUUID()];
    const items=inbox.map((inboxId,i)=>{
      const p=payload({action:'confirm',source:{rawText:'PRIVATE '+i,parsed:null,parserVersion:null,inboxId}});
      p.reviewed.vessel='TEST '+i;
      return p;
    });
    const input={action:'confirm-batch',batchId,items,requestId:randomUUID(),dataMode:'live'};
    const write=(v=input,i=1)=>call(i,'eco_write_email_batch',v);
    const read=i=>as(i,`select public.eco_get_email_batch(${lit(batchId)})`).then(JSON.parse);
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(token)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    await query(`insert into eco_private.inbox_messages(id,source_id,provider,account_id,destination_id,provider_message_id,fingerprint,channel,sender_identity,sender_display,owner_id,status,raw_text,received_at,email_batch,batch_position,batch_size)
      values ${inbox.map((id,i)=>`(${lit(id)},${lit(sourceId)},'fixture','fixture-account','fixture-destination',${lit('mail-'+i)},repeat('b',64),'email','example','Example',${lit(users[1])},'accepted','PRIVATE ${i}',now(),${lit(batchId)},${i+1},3)`).join(',')}`);
    assert.deepEqual((await read(1)).items.map(row=>row.inboxId),inbox);
    await assert.rejects(read(0),/outstanding/);
    await assert.rejects(write(input,0),/not found/);
    await assert.rejects(write(),/route unavailable/);
    await query(`insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Fixture device',true,now()),('singapore',${lit(users[1])},'Fixture destination',false,now())`);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(token)})`);
    for(const partial of [items.slice(0,2),[items[0],items[0],items[2]],[...items].reverse()])
      await assert.rejects(write({...input,items:partial}),/outstanding/);
    await query(`update eco_private.whatsapp_routes set msc_group_name='Synthetic fleet' where owner_id=${lit(users[1])}`);
    const dual={...input,items:items.map(item=>({...item,spcDestination:'msc'}))};
    const mixed=structuredClone(dual);mixed.items[1].spcDestination='private';
    await assert.rejects(write(mixed),/WhatsApp route changed/);
    const choice=await as(1,`savepoint dual; select public.eco_write_email_batch(${json(dual)});
      select public.eco_sent_email_batch(${json({action:'read-batch',dataMode:'live',batchId})});
      rollback to savepoint dual`);
    assert.ok(JSON.parse(choice.split('\n')[1]).items.every(r=>r.queue.spcDestination==='msc'));
    await query(`update eco_private.whatsapp_routes set msc_group_name=null where owner_id=${lit(users[1])}`);
    const saved={...input,action:'save-batch',requestId:randomUUID(),items:items.map(item=>({...item,action:'save',requestId:randomUUID()}))};
    saved.items[2].reviewed={...saved.items[2].reviewed,imo:''};
    await write(saved);
    assert.equal((await read(1)).items[2].record.reviewed.imo,'');
    for(const item of items)item.expectedRevision=1;
    const bad=structuredClone(input);bad.items[2].reviewed.imo='';
    await assert.rejects(write(bad),/seven-digit/);
    assert.equal((await read(1)).items[0].record.revision,1);
    assert.deepEqual(await op('claim'),{job:null});
    // Run the same batch against a paused device in an isolated transaction.
    assert.equal((await op('pause')).accepted,true);
    const stopped=await as(1,`savepoint paused; select public.eco_write_email_batch(${json(input)});
      select public.eco_sent_email_batch(${json({action:'read-batch',dataMode:'live',batchId})});
      rollback to savepoint paused`);
    const pausedRows=JSON.parse(stopped.split('\n')[1]).items;
    assert.equal(pausedRows.length,3);
    assert.ok(pausedRows.every(r=>r.canResend && r.queue.outage==='paused' && r.queue.alert.automatic));
    await op('heartbeat');
    const [one,two]=await Promise.all([write(),write()]);
    assert.deepEqual(one,two);
    assert.deepEqual(one.ids,items.map(row=>row.id));
    await assert.rejects(write({...input,requestId:randomUUID()}),/outstanding/);
    const {job}=await op('claim');
    assert.deepEqual(job.items.map(i=>i.vessel),items.map(i=>i.reviewed.vessel));
    assert.doesNotMatch(JSON.stringify(job),/PRIVATE|rawText|buyer|source|remarks|formattedText|warnings/);
    const board=JSON.parse(await as(2,'select public.eco_read_supplier_board()'));
    assert.ok(board.items.every(row=>row.batchId===batchId && row.delivery==='claimed'));
    assert.match(board.items[0].replyScope,/^[0-9a-f]{32}$/);
    assert.equal(new Set(board.items.map(row=>row.replyScope)).size,1);
    assert.doesNotMatch(JSON.stringify(board),/PRIVATE|rawText|providerMessageId/);
    assert.deepEqual(await op('reserve',{...job,id:items[1].id}),{accepted:false});
    await assert.rejects(mutate(1,{id:items[1].id,action:'cancel',requestId:randomUUID(),dataMode:'live',expectedRevision:2}),/batch delivery/);
    const sentBatch=(input={},i=1)=>call(i,'eco_sent_email_batch',{action:'read-batch',dataMode:'live',batchId,...input});
    const targets=items.map(({id})=>({id,expectedRevision:2}));
    const cancel={action:'cancel-batch',requestId:randomUUID(),items:targets};
    const resend={action:'retry-batch',requestId:randomUUID(),items:targets};
    await assert.rejects(sentBatch({},0),/unavailable/);
    await assert.rejects(sentBatch({...cancel,dataMode:'test'}));
    await assert.rejects(sentBatch(cancel),/current batch/);
    await assert.rejects(sentBatch(resend),/current batch/);
    let attempt=job;
    for(let n=1;n<=2;n++) {
      assert.equal((await op('failed-before-send',attempt)).accepted,true);
      assert.equal((await op('failed-before-send',attempt)).accepted,true);
      assert.equal((await op('reserve',attempt)).accepted,false);
      assert.equal((await op('claim')).job,null);
      const review=await sentBatch();
      assert.deepEqual(review.items.map(v=>v.id),one.ids);
      assert.doesNotMatch(JSON.stringify(review),/PRIVATE|rawText|source|groupName|claimToken/);
      assert.ok(review.items.every(v=>v.canResend===(n===2) && v.queue.delivery===(n===2?'failed_before_send':'queued')
        && v.queue.retry===(n===2?undefined:n)));
      if(n===2)break;
      await query(`update eco_private.whatsapp_deliveries set updated_at=now()-interval '6 seconds'`);
      const prior=attempt;
      attempt=(await op('claim')).job;
      assert.notEqual(attempt.claimToken,prior.claimToken);
      assert.deepEqual(attempt.items,job.items);
      assert.equal((await op('reserve',prior)).accepted,false);
    }
    // An individual retry already succeeded. Never include it in the next message.
    await mutate(1,{...targets[0],action:'retry-delivery',requestId:randomUUID(),dataMode:'live'});
    const single=(await op('claim')).job;
    assert.equal(single.id,targets[0].id);
    assert.equal((await op('reserve',single)).accepted,true);
    assert.equal((await op('sent',single)).accepted,true);
    assert.deepEqual((await sentBatch()).items.map(v=>v.canResend),[false,true,true]);
    await assert.rejects(sentBatch(resend),/current batch/);
    await assert.rejects(sentBatch(resend,0),/unavailable/);
    await assert.rejects(sentBatch({...resend,items:[targets[1],targets[1]]}),/current batch/);
    await assert.rejects(sentBatch({...resend,items:[targets[1],{...targets[2],expectedRevision:1}]}),/revision conflict/);
    assert.equal((await op('claim')).job,null);
    resend.items=targets.slice(1);
    const [a,b]=await Promise.all([sentBatch(resend),sentBatch(resend)]);
    assert.deepEqual(a,b);
    assert.deepEqual(a.ids,one.ids.slice(1));
    await assert.rejects(sentBatch({...resend,action:'cancel-batch'}),/payload conflict/);
    const combined=(await op('claim')).job;
    assert.deepEqual(combined.items,job.items.slice(1));
    assert.equal((await op('reserve',combined)).accepted,true);
    assert.equal((await op('reserve',combined)).accepted,false);
    assert.equal((await op('failed-before-send',combined)).accepted,false);
    assert.equal((await op('review',combined)).accepted,true);
    const uncertain = await sentBatch();
    assert.deepEqual(uncertain.items.map(row=>row.canResendUnconfirmed),[false,true,true]);
    assert.ok(uncertain.items.every(row=>row.batchCanResend));
    const retryUnknown={...resend,requestId:randomUUID(),items:resend.items.map(row=>({...row,expectedRevision:3,unconfirmed:true}))};
    await assert.rejects(sentBatch({...retryUnknown,items:resend.items.map(row=>({...row,expectedRevision:3}))}),/current batch/);
    await assert.rejects(sentBatch({...retryUnknown,items:[{...targets[0],expectedRevision:3,unconfirmed:true}]}),/current batch/);
    await assert.rejects(sentBatch({...retryUnknown,action:'cancel-batch'}),/Invalid resend/);
    await assert.rejects(sentBatch(retryUnknown,0),/unavailable/);
    const retries=await Promise.all([sentBatch(retryUnknown),sentBatch(retryUnknown)]);
    assert.deepEqual(retries[0],retries[1]);
    assert.deepEqual(retries[0].ids,one.ids.slice(1));
    const resent=(await op('claim')).job;
    assert.deepEqual(resent.items,combined.items);
    assert.equal((await op('reserve',resent)).accepted,true);
    assert.equal((await op('sent',resent)).accepted,true);
    assert.ok((await sentBatch()).items.every(row=>!row.batchCanResend));
    await assert.rejects(sentBatch({...retryUnknown,requestId:randomUUID()}),/current batch/);
    assert.deepEqual(await op('claim'),{job:null});
    assert.deepEqual((await get(1)).items.map(i=>i.queue.delivery),['sent','sent','sent']);
    const amendment=structuredClone(items[1]);amendment.reviewed.eta='21 OCT';
    await mutate(1,{...amendment,requestId:randomUUID(),action:'amend',expectedRevision:4});
    const next=(await op('claim')).job;
    assert.equal(next.event,'amend');assert.equal(next.id,items[1].id);assert.equal(next.items,undefined);
    assert.equal((await op('review',next)).accepted,true);
    await assert.rejects(sentBatch({...cancel,items:[{...targets[1],expectedRevision:4}]}),/revision conflict/);
    assert.ok((await sentBatch()).items.every(row=>!row.batchCanResend));
    const individual={...targets[1],action:'resend-unconfirmed',dataMode:'live',expectedRevision:5,requestId:randomUUID()};
    await assert.rejects(mutate(0,individual),/not found/);
    const again=await mutate(1,individual);
    assert.equal(again.item.queue.delivery,'queued');
    assert.deepEqual(again,await mutate(1,individual));
    const amended=(await op('claim')).job;
    assert.equal(amended.event,'amend');
    assert.equal((await op('reserve',amended)).accepted,true);
    assert.equal((await op('sent',amended)).accepted,true);
    await assert.rejects(mutate(1,{...individual,expectedRevision:6,requestId:randomUUID()}),/delivery changed/);
    cancel.items=[{...targets[0],expectedRevision:3},{...targets[2],expectedRevision:4}];
    // Cancel one delivered and one unconfirmed row together without retrying or claiming delivery.
    await query(`update eco_private.whatsapp_deliveries set status='manual_review' where enquiry_id=${lit(targets[2].id)}`);
    await assert.rejects(sentBatch(cancel,0),/unavailable/);
    const cancelled=await sentBatch(cancel);
    assert.equal(await query(`select details->>'previousDelivery' from eco_private.commercial_enquiry_history where enquiry_id=${lit(targets[2].id)} and action='cancel'`),'manual_review');
    assert.deepEqual(cancelled,await sentBatch(cancel));
    assert.deepEqual((await sentBatch()).items.map(v=>v.id),[targets[1].id]);
    for(const {id} of cancel.items)assert.equal((await get(1,{id})).item.outcome,'cancelled');
    assert.equal((await op('claim')).job,null);
  });
  await t.test('operator checks are single-use, time-limited and isolated from real trades',async()=>{
    await seed();
    const key='e'.repeat(64),run=randomUUID();
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    for(const role of ['anon','authenticated','service_role']) {
      await assert.rejects(query(`set role ${role};select * from eco_private.whatsapp_dispatch_checks`),/permission denied/);
      await assert.rejects(query(`set role ${role};select eco_private.dispatch_check(null,'claim',null,null,now())`),/permission denied/);
    }
    await query(`insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Synthetic operator',true,now()),('singapore',${lit(users[1])},'Synthetic TEST Group',false,now())`);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    const stage=(ordinal,expired=false,owner=1)=>query(`insert into eco_private.whatsapp_dispatch_checks(run_id,ordinal,centre,owner_id,group_name,route_enabled_at,device_issued_at,queued_at)
      select ${lit(run)},${ordinal},r.centre,r.owner_id,r.group_name,r.enabled_at,d.issued_at,now()-interval '${expired?181:0} seconds'
      from eco_private.whatsapp_routes r join eco_private.whatsapp_dispatchers d using(centre) where r.owner_id=${lit(users[owner])}`);
    await assert.rejects(stage(1,false,0),/check constraint/);
    await stage(1,true);assert.equal((await op('claim')).job,null);
    await stage(2);
    assert.equal((await op('disconnect')).accepted,false);
    const trade=await mutate(1,payload({action:'confirm'}));
    const real=(await op('claim')).job;assert.equal(real.id,trade.item.id);
    assert.equal((await op('reserve',real)).accepted,true);await op('sent',real);
    const race=await Promise.all([op('claim'),op('claim')]);
    const checks=race.map(r=>r.job).filter(Boolean);assert.equal(checks.length,1);
    const check=checks[0];assert.equal(check.event,'diagnostic');assert.equal(check.ordinal,2);
    assert.equal(check.groupName,'Synthetic TEST Group');
    assert.equal((await op('disconnect')).accepted,false);
    assert.equal((await op('reserve',{...check,claimToken:randomUUID()})).accepted,false);
    assert.equal((await op('sent',check)).accepted,false);
    assert.equal((await op('reserve',check)).accepted,true);
    assert.equal((await op('reserve',check)).accepted,false);
    assert.equal((await op('claim')).job,null);
    assert.equal((await op('sent',check)).accepted,true);
    assert.equal((await op('sent',check)).accepted,true);
    assert.equal((await op('claim')).job,null);
    await stage(3);const changed=(await op('claim')).job;
    await query(`update eco_private.whatsapp_routes set group_name='Updated TEST destination' where owner_id=${lit(users[1])}`);
    assert.equal((await op('reserve',changed)).accepted,false);
    await stage(4);const interrupted=(await op('claim')).job;
    await op('reserve',interrupted);
    await query("update eco_private.whatsapp_dispatch_checks set reserved_at=now()-interval '46 seconds' where ordinal=4");
    assert.equal((await op('claim')).job,null);
    assert.equal(await query("select outcome from eco_private.whatsapp_dispatch_checks where ordinal=4"),'review');
    assert.equal((await op('sent',interrupted)).accepted,false);
    assert.equal(await query('select count(*) from eco_private.commercial_enquiries'),'1');
    assert.equal(await query('select count(*) from eco_private.whatsapp_deliveries'),'1');
  });
  await t.test('idle rotation requires a healthy current pairing, never extends on replay or crosses work',async()=>{
    await seed();
    const key='a'.repeat(64),next='b'.repeat(64),other='c'.repeat(64);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])};
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at)
        values('singapore',${lit(users[0])},'Synthetic TEST Group',true,now())`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    const rpc=sql=>query('set role service_role;select public.'+sql).then(JSON.parse);
    const op=(action,k=key)=>rpc(`eco_whatsapp_dispatch(${lit(k)},${lit(action)})`);
    const renew=(k=key,n=next)=>rpc(`eco_renew_dispatcher(${lit(k)},${lit(n)})`);
    const change=sql=>query('update eco_private.whatsapp_dispatchers set '+sql);
    const stamp=()=>query('select issued_at,last_seen_at from eco_private.whatsapp_dispatchers');
    await assert.rejects(as(0,`select public.eco_renew_dispatcher(${lit(key)},${lit(next)})`),/permission denied/);
    await assert.rejects(renew(key,key),/Invalid dispatcher/);
    await assert.rejects(renew(key,'bad'),/Invalid dispatcher/);
    assert.deepEqual(await op('claim'),{job:null});
    assert.deepEqual(await renew(),{renewed:false});
    await change("issued_at=now()-interval '61 days',last_seen_at=now()-interval '2 minutes'");
    assert.deepEqual(await renew(),{renewed:false});
    assert.deepEqual(await op('claim'),{job:null,renew:true});
    await op('pause');
    assert.deepEqual(await renew(),{renewed:false});
    await op('heartbeat');
    await query(`insert into eco_private.whatsapp_dispatch_checks(run_id,ordinal,centre,owner_id,group_name,route_enabled_at,device_issued_at,queued_at)
      select gen_random_uuid(),1,r.centre,r.owner_id,r.group_name,r.enabled_at,d.issued_at,now()
      from eco_private.whatsapp_routes r join eco_private.whatsapp_dispatchers d using(centre) where r.owner_id=${lit(users[0])}`);
    assert.deepEqual(await renew(),{renewed:false});
    const check=await op('claim');
    assert.equal(check.job.event,'diagnostic');
    assert.equal(check.renew,undefined);
    assert.deepEqual(await renew(),{renewed:false});
    await rpc(`eco_whatsapp_dispatch(${lit(key)},'failed-before-send',${lit(check.job.id)},${lit(check.job.claimToken)})`);
    assert.deepEqual(await renew(),{renewed:true});
    const issued=await stamp();
    assert.deepEqual(await renew(),{renewed:true});
    assert.equal(await stamp(),issued);
    await assert.rejects(op('claim'),/not connected/);
    await assert.rejects(renew(key,other),/not connected/);
    assert.deepEqual(await op('claim',next),{job:null});
    await query('update eco_private.whatsapp_routes set may_connect=false');
    await assert.rejects(renew(),/not connected/);
    await query('update eco_private.whatsapp_routes set may_connect=true');
    await change("issued_at=now()-interval '90 days'");
    await assert.rejects(renew(),/not connected/);
    await assert.rejects(renew(next,other),/not connected/);
  });
  await t.test('screen and offline alarms coalesce per outage, renewals never use WhatsApp',async()=>{
    await seed();
    const key='1'.repeat(64);
    await query(`update eco_private.users set is_spc_trader=true,phone='+12025550100' where id=${lit(users[0])};
      insert into eco_private.owner_capabilities(owner_id) values(${lit(users[0])});
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at)
        values('singapore',${lit(users[0])},'Synthetic operator',true,now())`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    const rpc=sql=>query('set role service_role;select public.'+sql);
    const block=()=>rpc(`eco_dispatch_blocked(${lit(key)})`);
    const op=action=>rpc(`eco_whatsapp_dispatch(${lit(key)},${lit(action)})`);
    const claim=(screen=false)=>rpc(`eco_claim_dispatch_health(${screen})`);
    const finish=(r,outcome,wa=null)=>rpc(`eco_finish_dispatch_health(${lit(r.id)},${lit(r.claim)},${lit(outcome)},${wa?lit(wa):'null'})`);
    await assert.rejects(as(0,'select public.eco_claim_dispatch_health(false)'),/permission denied/);
    await assert.rejects(rpc("eco_dispatch_blocked('unpaired')"),/not connected/);
    await op('heartbeat');
    assert.equal(await claim(),'');
    assert.equal(await query('select eco_private.dispatch_outage()'),'ready');
    assert.equal(await block(),'t');
    assert.equal(await query('select eco_private.dispatch_outage()'),'offline');
    assert.equal(await block(),'f');
    const screen=JSON.parse(await claim(true));
    assert.equal(screen.reason,'screen');
    assert.equal(screen.recipient,'commercial-fixture-0@example.test');
    assert.equal(screen.phone,'+12025550100');
    assert.equal(await claim(),'');
    assert.equal(await finish(screen,'accepted'),'f');
    assert.equal(await finish(screen,'retry','unconfirmed'),'t');
    assert.equal(await finish(screen,'accepted','accepted'),'f');
    await query("update eco_private.dispatch_health_notices set mail_after=now()");
    const retry=JSON.parse(await claim());
    assert.equal(retry.phone,undefined);
    assert.equal(await finish(retry,'accepted'),'t');
    assert.equal(await block(),'f');
    await op('claim');
    assert.equal(await query('select eco_private.dispatch_outage()'),'ready');
    assert.equal(await block(),'t');
    await op('claim');
    assert.equal(await claim(),'');
    await op('pause');
    await query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '2 minutes'");
    assert.equal(await block(),'f');
    assert.equal(await claim(),'');
    await op('heartbeat');
    await query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '2 minutes'");
    assert.equal(await claim(true),'');
    const offline=JSON.parse(await claim());
    assert.equal(offline.reason,'offline');
    assert.equal(await finish(offline,'accepted','accepted'),'t');
    assert.equal(await block(),'f');
    assert.equal(await claim(),'');
    await op('claim');
    for(const [days,reason] of [[77,'renew14'],[89,'renew1']]){
      await query(`update eco_private.whatsapp_dispatchers set issued_at=now()-interval '${days} days'`);
      const notice=JSON.parse(await claim());
      assert.equal(notice.reason,reason);
      assert.equal(notice.phone,undefined);
      assert.equal(await finish(notice,'accepted'),'t');
      assert.equal(await claim(),'');
    }
    assert.equal(await query('select count(*) from eco_private.whatsapp_deliveries'),'0');
  });
  await t.test('disconnect revokes only an idle device, preserves routes and allows a fresh pairing',async()=>{
    await seed();
    const key='4'.repeat(64), next='5'.repeat(64);
    const pair=token=>as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(token)})`);
    const op=(action,token=key,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(token)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    const route=async()=>JSON.parse(await as(0,'select public.eco_whatsapp_route()')).routes[0];
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])};
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Synthetic operator',true,now()),('singapore',${lit(users[1])},'Synthetic group',false,now())`);
    await pair(key);
    await op('heartbeat');
    const routes=()=>query('select jsonb_agg(to_jsonb(r) order by owner_id) from eco_private.whatsapp_routes r');
    const original=await routes();
    await assert.rejects(op('disconnect',next),/not connected/);
    await assert.rejects(as(0,`select public.eco_whatsapp_dispatch(${lit(key)},'disconnect')`),/permission denied/);
    await mutate(1,payload({action:'confirm'}));
    assert.equal((await op('disconnect')).accepted,false);
    const job=(await op('claim')).job;
    assert.equal((await op('disconnect')).accepted,false);
    assert.equal((await op('reserve',key,job)).accepted,true);
    assert.equal((await op('disconnect')).accepted,false);
    assert.equal((await op('sent',key,job)).accepted,true);
    await op('pause');
    assert.equal((await route()).paired,true);
    assert.equal((await op('disconnect')).accepted,true);
    const info=await route();
    assert.equal(info.paired,false);
    assert.equal(info.paused,false);
    assert.equal(info.connected,false);
    assert.equal(await query('select eco_private.dispatch_outage()'),'offline');
    assert.equal(await routes(),original);
    assert.equal(await query("select status from eco_private.whatsapp_deliveries"),'sent');
    assert.equal(await query("select count(*) from eco_private.administration_events where action='whatsapp-dispatcher-disconnected'"),'1');
    for(const action of ['claim','heartbeat','disconnect'])await assert.rejects(op(action),/not connected/);
    await pair(next);
    await op('heartbeat',next);
    await assert.rejects(op('disconnect'),/not connected/);
    assert.equal((await route()).connected,true);
    assert.equal((await op('disconnect',next)).accepted,true);
  });
  await t.test('STEM, late receipts, unique alerts and retries share one live claim',async()=>{
    await seed();
    const key='d'.repeat(64);
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    const confirm=async vessel=>(await mutate(1,payload({action:'confirm',reviewed:{...payload().reviewed,vessel}}))).item;
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])};
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Synthetic operator',true,now()),('singapore',${lit(users[1])},'Synthetic group',false,now())`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    await op('heartbeat');
    const state=async e=>(await get(1,{id:e.id})).item.queue.delivery;
    const issue=()=>query('set role service_role;select public.eco_claim_dispatch_issue()').then(s=>s&&JSON.parse(s));
    const assign=e=>call(1,'eco_mutate_fixture',{dataMode:'live',action:'assign',requestId:randomUUID(),enquiryId:e.id,expectedRevision:0,
      supplierTraderId:users[2],date:'2026-10-20',eta:'2026-10-21',etaEnd:null,etaKind:'date',etaReviewed:false});
    const older=(job,seconds)=>query("update eco_private.whatsapp_deliveries set proof_since=now()-interval '"+seconds+" seconds' where claim_token="+lit(job.claimToken));
    const reserve=async()=>{const job=(await op('claim')).job;assert.equal((await op('reserve',job)).accepted,true);return job;};
    const bundle=async()=>{
      const a=await confirm('ONE SHIP'),b=await confirm('TWO SHIPS');
      await query("update eco_private.whatsapp_deliveries set bundle_id="+lit(randomUUID())+",bundle_position=case when enquiry_id="+lit(a.id)+" then 1 else 2 end where status='queued'");
      return [a,b];
    };
    const first=await confirm('FIRST SHIP');
    await assign(first);
    assert.equal((await op('claim')).job,null);
    const second=await confirm('SECOND SHIP');
    const j=(await op('claim')).job;
    await assign(second);
    assert.equal((await op('reserve',j)).accepted,false);
    assert.equal(await state(second),undefined);
    const [a,b]=await bundle();
    const bulk=(await op('claim')).job;
    await assign(b);
    assert.equal((await op('reserve',bulk)).accepted,false);
    assert.equal(await state(a),'failed_before_send');
    assert.equal(await state(b),undefined);
    const active=await confirm('ACTIVE SHIP');
    const original=await reserve();
    await assert.rejects(assign(active),/Wait for the WhatsApp/);
    assert.equal((await op('failed-before-send',original)).accepted,false);
    assert.equal((await op('reserve',original)).accepted,false);
    await query("insert into eco_private.owner_capabilities(owner_id) values("+lit(users[0])+");update eco_private.users set phone='+12025550100' where id="+lit(users[0]));
    await assert.rejects(as(0,'select public.eco_claim_dispatch_issue()'),/permission denied/);
    await older(original,59);
    assert.equal(await issue(),'');
    const other=await confirm('OTHER SHIP');
    await older(original,61);
    await query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '61 seconds'");
    const watch=await op('watch',original);
    assert.equal(watch.groupName,original.groupName);
    assert.equal(watch.wake,true);
    assert.equal((await op('watch',original)).wake,false);
    assert.equal((await op('watch',{...original,claimToken:randomUUID()})).accepted,false);
    assert.equal((await op('reserve',original)).accepted,false);
    assert.equal(await state(active),'sending');
    const warning=await issue();
    assert.equal(warning.reason,'receipt');
    assert.equal(warning.phone,'+12025550100');
    assert.equal(warning.reference,original.reference);
    assert.equal(await issue(),'');
    const next=await reserve();
    assert.equal(next.id,other.id);
    assert.equal((await op('sent',original)).accepted,true);
    assert.equal((await op('sent',original)).accepted,true);
    assert.equal(await state(other),'sending');
    await op('sent',next);
    await assign(active);
    const pair=await bundle();
    const batch=await reserve();
    await older(batch,70);
    await query("update eco_private.whatsapp_deliveries set lease_until=now()-interval '1 second' where status='sending';select eco_private.expire_dispatch()");
    for(const e of pair)assert.equal(await state(e),'manual_review');
    assert.equal((await op('sent',{...batch,id:pair[1].id})).accepted,false);
    assert.equal((await op('sent',batch)).accepted,true);
    for(const e of pair)assert.equal(await state(e),'sent');
    assert.equal(await issue(),'');
    const stale=await confirm('STALE SHIP');
    const prior=await reserve();
    await op('review',prior);
    await mutate(1,{dataMode:'live',requestId:randomUUID(),action:'resend-unconfirmed',id:stale.id,expectedRevision:stale.revision});
    assert.equal((await op('sent',prior)).accepted,false);
    const dup=(await op('claim')).job;
    const behindDuplicate=await confirm('QUEUED BEHIND DUPLICATE');
    await query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '25 seconds'");
    assert.equal((await op('duplicate',dup)).accepted,true);
    assert.equal((await op('duplicate',dup)).accepted,true);
    assert.equal((await op('sent',dup)).accepted,false);
    const stillQueued=(await op('claim')).job;
    assert.equal(stillQueued?.id,behindDuplicate.id,'A slow duplicate report must not mark the next enquiry offline');
    assert.equal((await op('reserve',stillQueued)).accepted,true);
    assert.equal((await op('sent',stillQueued)).accepted,true);
    assert.equal((await op('claim')).job,null);
    assert.equal((await issue()).reason,'duplicate');
    assert.equal(await issue(),'');
    await confirm('NO CONNECTION');
    const disconnected=await reserve();
    await older(disconnected,61);
    assert.equal((await issue()).reason,'receipt');
    await op('review',disconnected);
    assert.equal((await op('sent',disconnected)).accepted,true);
    assert.equal(await issue(),'');
  });
  await t.test('a slow but live dispatcher keeps its retry and the work behind it, without reviving stale or paused claims',async()=>{
    await seed();
    const key='d'.repeat(64);
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    const slow=()=>query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '20 seconds'");
    const confirm=async vessel=>(await mutate(1,payload({action:'confirm',reviewed:{...payload().reviewed,vessel}}))).item;
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])};
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Synthetic operator',true,now()),('singapore',${lit(users[1])},'Synthetic group',false,now())`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    await op('heartbeat');
    const first=await confirm('SYNTHETIC ONE');
    const job=(await op('claim')).job;
    await slow();
    assert.equal((await op('failed-before-send',job)).accepted,true);
    assert.equal((await op('claim')).job,null); // Five-second backoff still applies.
    assert.equal((await get(1,{id:first.id})).item.queue.delivery,'queued');
    await query("update eco_private.whatsapp_deliveries set updated_at=now()-interval '6 seconds' where status='queued'");
    const retry=(await op('claim')).job;
    assert.equal(retry.id,first.id);
    assert.notEqual(retry.claimToken,job.claimToken);
    assert.equal((await op('reserve',retry)).accepted,true);
    await slow();
    const second=await confirm('SYNTHETIC TWO');
    assert.equal((await op('sent',retry)).accepted,true);
    const next=(await op('claim')).job;
    assert.equal(next.id,second.id);
    await slow();
    const third=await confirm('SYNTHETIC THREE');
    assert.equal((await op('review',next)).accepted,true);
    const last=(await op('claim')).job;
    assert.equal(last.id,third.id);
    assert.equal(await query('select count(*) from eco_private.dispatch_alerts'),'0');
    await op('pause');
    assert.equal((await op('reserve',last)).accepted,false);
    assert.equal((await op('review',last)).accepted,true);
    assert.equal(await query('select eco_private.dispatch_outage()'),'paused');
    await op('heartbeat');
    await slow();
    assert.equal((await op('sent',retry)).accepted,true);
    assert.equal((await op('review',job)).accepted,false);
    assert.equal(await query('select eco_private.dispatch_outage()'),'offline');
  });
  await t.test('offline dispatch fails safely, a failed retry can be reported once, and a cancelled match is reissued',async()=>{
    await seed();
    const list=i=>call(i,'eco_list_enquiry_inbox',{dataMode:'live'});
    const key='d'.repeat(64);
    const op=(action,job)=>query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},${lit(action)},${job?lit(job.id):'null'},${job?lit(job.claimToken):'null'})`).then(JSON.parse);
    const act=(item,action)=>mutate(1,{action,id:item.id,requestId:randomUUID(),dataMode:'live',expectedRevision:item.revision});
    const report=(item,i=1)=>as(i,`select public.eco_report_dispatch(${lit(item.id)},${item.revision})`).then(JSON.parse);
    const stall=()=>query("update eco_private.whatsapp_deliveries set updated_at=now()-interval '31 seconds' where status='queued'");
    await query(`insert into eco_private.owner_capabilities(owner_id) values(${lit(users[0])});
      insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Test operator',true,now()),('singapore',${lit(users[1])},'Test group',false,now())`);
    await assert.rejects(as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`),/denied/i);
    await query(`update eco_private.users set phone='+12025550100' where id=${lit(users[0])}`);
    const first=(await mutate(1,payload({action:'confirm'}))).item;
    assert.equal(first.queue.delivery,'failed_before_send');
    assert.equal(first.queue.outage,'offline');
    assert.equal((await list(1)).deliveryFailures,1);
    const firstVersion=(await list(1)).deliveryFailureVersion;
    assert.ok(Number.isSafeInteger(firstVersion) && firstVersion > 0);
    assert.equal((await list(0)).deliveryFailureVersion,undefined);
    assert.equal((await list(0)).deliveryFailures,0);
    assert.equal((await get(1,{id:first.id})).item.queue.attempts,0);
    await assert.rejects(report(first),/current delivery/);
    const second=(await act(first,'retry-delivery')).item;
    assert.notEqual((await list(1)).deliveryFailureVersion,firstVersion);
    assert.equal(second.queue.userRetries,1);
    assert.equal(second.queue.alert.automatic,true);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    assert.equal((await op('claim')).job,null);
    await assert.rejects(report(second,0),/current delivery/);
    await assert.rejects(as(1,'select public.eco_claim_dispatch_mail()'),/permission denied/);
    const claimMail=()=>query('set role service_role;select public.eco_claim_dispatch_mail()');
    const mail=JSON.parse(await claimMail());
    assert.equal(mail.recipient,'commercial-fixture-0@example.test');
    assert.equal(mail.reference,first.reference);
    assert.equal(mail.phone,'+12025550100');
    assert.equal(mail.automatic,true);
    assert.equal(await claimMail(),'');
    assert.equal(await query(`set role service_role;select public.eco_finish_dispatch_alert(${lit(mail.id)},${lit(mail.claim)},'accepted','accepted')`),'t');
    assert.equal((await get(1,{id:first.id})).item.queue.alert.whatsapp,'accepted');
    const routeState=async()=>JSON.parse(await as(0,'select public.eco_whatsapp_route()')).routes[0];
    assert.equal((await routeState()).connected,true);
    await op('pause');
    assert.deepEqual(await op('claim'),{job:null,paused:true});
    assert.equal((await routeState()).connected,false);
    assert.equal((await routeState()).paused,true);
    const paused=(await act(second,'retry-delivery')).item;
    assert.equal(paused.queue.outage,'paused');
    assert.equal(await claimMail(),'');
    await op('heartbeat');
    const ready=(await act(paused,'retry-delivery')).item;
    assert.equal((await routeState()).connected,true);
    await query("update eco_private.whatsapp_dispatchers set last_seen_at=now()-interval '17 seconds'");
    assert.equal((await routeState()).connected,false);
    assert.equal((await routeState()).paused,false);
    assert.equal((await list(1)).deliveryFailures,1);
    assert.equal((await op('claim')).job,null);
    const manual=(await act(ready,'retry-delivery')).item;
    const rejected=(await op('claim')).job;
    await op('failed-before-send',rejected);
    await stall();
    await op('failed-before-send',(await op('claim')).job);
    for (const result of await Promise.all([report(manual),report(manual)])) assert.equal(result.state,'pending');
    const notice=JSON.parse(await claimMail());
    assert.equal(notice.automatic,false);
    assert.equal(await claimMail(),'');
    assert.equal(await query(`set role service_role;select public.eco_finish_dispatch_alert(${lit(notice.id)},${lit(notice.claim)},'accepted','failed')`),'t');
    assert.equal((await report(manual)).state,'accepted');
    const third=(await act(manual,'retry-delivery')).item;
    const job=(await op('claim')).job;
    assert.equal(job.reissue,null);
    await op('reserve',job);
    await op('sent',job);
    await act(third,'cancel');
    const repeat=payload({action:'confirm'});
    repeat.reviewed.eta=repeat.reviewed.eta.toLowerCase();
    const fresh=(await mutate(1,repeat)).item;
    const reissue=(await op('claim')).job;
    assert.equal(reissue.reissue,fresh.reference);
    assert.notEqual(reissue.id,first.id);
    assert.equal((await op('reserve',reissue)).accepted,true);
    assert.equal((await op('reserve',reissue)).accepted,false);
    assert.equal((await op('sent',reissue)).accepted,true);
    await mutate(1,payload({action:'confirm'}));
    assert.equal((await op('claim')).job.reissue,null,'an older cancellation must not authorize another active duplicate');
    assert.equal((await list(1)).deliveryFailures,0);
  });
  await t.test('only a live admin sees a stalled dispatcher, independent of new arrivals and heartbeats',async()=>{
    await seed();
    const alerts=i=>call(i,'eco_list_enquiry_inbox',{dataMode:'live'});
    const key='d'.repeat(64);
    await query(`insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at) values
      ('singapore',${lit(users[0])},'Synthetic operator',true,now()),('singapore',${lit(users[1])},'Synthetic group',false,now())`);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(key)})`);
    await query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},'heartbeat')`);
    const first=await mutate(1,payload({action:'confirm'}));
    assert.equal((await alerts(0)).dispatcherStalled,undefined);
    await query("update eco_private.whatsapp_deliveries set updated_at=now()-interval '61 seconds'");
    await mutate(1,payload({action:'confirm'}));
    await query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(key)},'heartbeat')`);
    assert.equal((await alerts(0)).dispatcherStalled,true);
    for(const i of [1,2,3])assert.equal((await alerts(i)).dispatcherStalled,undefined);
    await query("update eco_private.whatsapp_deliveries set updated_at=now()-interval '90 seconds'");
    await query(`update eco_private.whatsapp_deliveries set status='sent',updated_at=now() where enquiry_id=${lit(first.item.id)}`);
    assert.equal((await alerts(0)).dispatcherStalled,undefined);
    await query("update eco_private.whatsapp_deliveries set updated_at=now()-interval '61 seconds' where status='sent'");
    assert.equal((await alerts(0)).dispatcherStalled,true);
    await query("update eco_private.whatsapp_deliveries set status='manual_review' where status='queued'");
    assert.equal((await alerts(0)).dispatcherStalled,undefined);
  });
  await t.test('local ECO dispatcher sees only new jobs for enabled routes and holds ambiguous attempts', async () => {
    await seed();
    const credential = 'a'.repeat(64), replacement = 'b'.repeat(64);
    const op = (action, job, token = credential) => query(`set role service_role;select public.eco_whatsapp_dispatch(${lit(token)},${lit(action)},${job ? lit(job.id) : 'null'},${job ? lit(job.claimToken) : 'null'})`).then(JSON.parse);
    const route = (user, centre, name, operator = false, enabled = false) => query(`insert into eco_private.whatsapp_routes(centre,owner_id,group_name,may_connect,enabled_at)
      values(${lit(centre)},${lit(users[user])},${lit(name)},${operator},${enabled ? 'now()' : 'null'})`);
    const confirm = (user, portId = 'port-singapore') => {
      const input = payload({ action: 'confirm' }); input.reviewed.portId = portId;
      return mutate(user, input);
    };
    await route(0,'singapore','Fixture Pilot',true);
    await route(1,'singapore','Fixture Existing');
    await assert.rejects(as(1,`select public.eco_connect_whatsapp_dispatcher(${lit(credential)})`),/denied/i);
    await assert.rejects(op('claim'),/not connected/i);
    const beforeConnect = await confirm(0);
    assert.equal(beforeConnect.item.queue.delivery,undefined);
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(credential)})`);
    await op('heartbeat');
    const visibleRoute = await as(0,'select public.eco_whatsapp_route()').then(JSON.parse);
    assert.deepEqual(visibleRoute.routes,[{ centre:'singapore',groupName:'Fixture Pilot',enabled:true,canConnect:true,connected:true,paired:true,paused:false }]);
    assert.equal((await as(1,'select public.eco_whatsapp_route()').then(JSON.parse)).routes[0].groupName,'Fixture Existing');
    assert.equal((await as(2,'select public.eco_whatsapp_route()').then(JSON.parse)).routes.length,0);
    await assert.rejects(as(0,`select public.eco_whatsapp_dispatch(${lit(credential)},'claim')`),/permission denied/i);
    await confirm(1); await confirm(0,'port-tokyo');
    assert.deepEqual(await op('claim'),{job:null});
    const own = await confirm(0);
    assert.equal(own.item.queue.delivery,'queued');
    const claims = await Promise.all([op('claim'),op('claim')]);
    const [job] = claims.map(result=>result.job).filter(Boolean);
    assert.equal(claims.filter(result=>result.job).length,1);
    assert.equal(job.id,own.item.id);
    assert.equal(job.groupName,'Fixture Pilot');
    assert.doesNotMatch(JSON.stringify(job),/PRIVATE|rawText|buyer|source|remarks|formattedText|warnings/);
    assert.deepEqual(await op('reserve',{...job,claimToken:randomUUID()}),{accepted:false});
    assert.deepEqual(await op('sent',job),{accepted:false});
    assert.deepEqual(await op('reserve',job),{accepted:true,sendWindowMs:10000});
    assert.deepEqual(await op('reserve',job),{accepted:false});
    assert.deepEqual(await op('sent',job),{accepted:true});
    assert.deepEqual(await op('sent',job),{accepted:true});
    assert.equal((await get(0,{id:job.id})).item.queue.delivery,'sent');
    const decision=(action,item,extra={})=>mutate(0,{action,id:item.id,requestId:randomUUID(),dataMode:'live',expectedRevision:item.revision,...extra});
    const initial=(await get(0,{id:job.id})).item;
    const amended=(await decision('amend',initial,{source:initial.source,workingText:'REVIEWED SOURCE',
      reviewed:{...initial.reviewed,eta:'21 OCT',remarks:'COQ REQUIRED / PRIVATE NOTE'}})).item;
    assert.equal(amended.confirmedAt,initial.confirmedAt);
    assert.equal(amended.queue.delivery,'queued');
    const board = async (args='') => JSON.parse(await as(2,'select public.eco_read_supplier_board('+args+')'));
    const first = await board();
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[3])}`);
    assert.deepEqual(JSON.parse(await as(3,'select public.eco_read_supplier_board()')),first);
    const boardAmend = first.items.find(item=>item.id===amended.id);
    assert.equal(boardAmend.event,'amend');
    assert.equal(boardAmend.eventRevision,amended.revision);
    assert.equal(boardAmend.message.eta,'21 OCT');
    assert.equal(boardAmend.previous.eta,initial.reviewed.eta);
    assert.equal(boardAmend.canReply,true);
    assert.doesNotMatch(JSON.stringify(first),/PRIVATE|group_name|groupName|previousReview|Fixture Changed/);
    assert.deepEqual(await board(lit(first.token)),{token:first.token});
    const index = await board(lit('0'.repeat(32)));
    assert.ok(index.index.some(([id,k])=>id===amended.id && k===boardAmend.key));
    assert.equal(index.items,undefined);
    assert.deepEqual((await board('p_ids=>array['+lit(amended.id)+'::uuid]')).items,[boardAmend]);
    assert.equal((await board('p_reply=>'+lit(amended.id)+',p_revision=>0')).group,null);
    const replyRoute=await board('p_reply=>'+lit(amended.id)+',p_revision=>'+amended.revision);
    assert.ok(replyRoute.group && Object.keys(replyRoute).length===1);
    await assert.rejects(as(1,'select public.eco_read_supplier_board()'),/denied/);
    const amendment=(await op('claim')).job;
    assert.equal(amendment.event,'amend');
    assert.equal(amendment.previous.eta,initial.reviewed.eta);
    assert.deepEqual(amendment.previous,boardAmend.previous);
    assert.deepEqual(amendment.specialTerms,['COQ REQUIRED']);
    assert.doesNotMatch(JSON.stringify(amendment),/PRIVATE NOTE/);
    await op('reserve',amendment);
    await assert.rejects(decision('cancel',amended),/finish/);
    await op('sent',amendment);
    const updated=(await decision('amend',amended,{source:amended.source,workingText:'REVIEWED SOURCE',
      reviewed:{...amended.reviewed,eta:'22 OCT'}})).item;
    const followUp=(await op('claim')).job;
    assert.equal(followUp.event,'amend');
    assert.equal(followUp.previous.eta,'21 OCT');
    assert.equal(followUp.eta,'22 OCT');
    assert.doesNotMatch(JSON.stringify(followUp),/PRIVATE NOTE|REVIEWED SOURCE/);
    await op('reserve',followUp);
    await op('sent',followUp);
    const postponed=(await decision('postpone',updated)).item;
    const closed=(await board()).items.find(item=>item.id===postponed.id);
    assert.equal(closed.status,'postponed');
    assert.equal(closed.canReply,false);
    assert.equal((await board('p_reply=>'+lit(postponed.id)+',p_revision=>'+postponed.revision)).group,null);
    assert.equal(postponed.outcome,'postponed');
    assert.equal((await get(0,{scope:'workbench'})).items.find(row=>row.id===postponed.id).outcome,'postponed');
    for(const i of [1,2,3])assert.equal((await get(i,{scope:'workbench'})).items.some(row=>row.id===postponed.id),false);
    const reoffer=(await decision('reoffer',postponed,{source:postponed.source,reviewed:postponed.reviewed})).item;
    assert.equal(reoffer.outcome,undefined);
    const reofferJob=(await op('claim')).job;
    assert.equal(reofferJob.event,'reoffer');
    const lost=(await decision('lost',reoffer,{lostReason:'NOT TIMELY OFFERED'})).item;
    assert.equal(lost.lostReason,'NOT TIMELY OFFERED');
    assert.deepEqual(await op('reserve',reofferJob),{accepted:false});
    assert.deepEqual(await op('claim'),{job:null});
    assert.equal((await get(0,{scope:'workbench'})).items.some(row=>row.id===lost.id),false);
    assert.equal((await get(0,{scope:'lost'})).items.find(row=>row.id===lost.id).lostReason,lost.lostReason);
    for(const i of [1,2,3]) {
     assert.deepEqual((await get(i,{scope:'lost'})).items,[]);
     const list=await get(i,{scope:'lost-records'});
     assert.equal(list.items.length,1);
     const row=list.items[0];
     assert.equal(row.id,lost.id);
     assert.equal(row.lostReason,lost.lostReason);
     assert.equal(row.queue,null);
     assert.doesNotMatch(JSON.stringify(row),/PRIVATE|rawText|buyer|source|remarks|formattedText|warnings|batchId|delivery|fixture/);
     await assert.rejects(get(i,{id:row.id}),/not found/);
     assert.equal((await get(i,{scope:'workbench'})).items.some(item=>item.ownerId!==users[i]),false);
    }
    const waiting = await confirm(0);
    const attempt = (await op('claim')).job;
    assert.equal(attempt.id,waiting.item.id);
    await op('reserve',attempt);
    await query(`update eco_private.whatsapp_deliveries set lease_until=now()-interval '1 second' where enquiry_id=${lit(attempt.id)}`);
    assert.deepEqual(await op('claim'),{job:null});
    assert.equal((await get(0,{id:attempt.id})).item.queue.delivery,'manual_review');
    await confirm(0);
    const changed = (await op('claim')).job;
    await query(`update eco_private.whatsapp_routes set group_name='Fixture Changed' where owner_id=${lit(users[0])}`);
    assert.deepEqual(await op('reserve',changed),{accepted:false});
    assert.equal((await get(0,{id:changed.id})).item.queue.delivery,'manual_review');
    await query(`update eco_private.users set is_spc_trader=true where id=${lit(users[0])}`);
    await as(0,`select public.eco_connect_whatsapp_dispatcher(${lit(replacement)})`);
    await assert.rejects(op('heartbeat'),/not connected/i);
    assert.deepEqual(await op('heartbeat',null,replacement),{centre:'singapore'});
    const toRetry = (await confirm(0)).item;
    const failed = (await op('claim',null,replacement)).job;
    assert.equal(failed.id,toRetry.id);
    assert.deepEqual(await op('failed-before-send',failed,replacement),{accepted:true});
    assert.deepEqual(await op('reserve',failed,replacement),{accepted:false});
    const other=(await confirm(0)).item;
    const ahead=(await op('claim',null,replacement)).job;
    assert.equal(ahead.id,other.id);
    await op('review',ahead,replacement);
    {
      await query(`update eco_private.whatsapp_deliveries set updated_at=now()-interval '16 seconds' where enquiry_id=${lit(failed.id)}`);
      const again=(await op('claim',null,replacement)).job;
      assert.equal(again.id,failed.id);
      assert.equal((await op('failed-before-send',again,replacement)).accepted,true);
    }
    const retry = {action:'retry-delivery',dataMode:'live',id:toRetry.id,expectedRevision:toRetry.revision,requestId:randomUUID()};
    await assert.rejects(mutate(2,retry),/not found/);
    await query(`update eco_private.whatsapp_routes set group_name='Fixture Other' where owner_id=${lit(users[0])}`);
    await assert.rejects(mutate(0,retry),/route has changed/);
    await query(`update eco_private.whatsapp_routes set group_name='Fixture Changed' where owner_id=${lit(users[0])}`);
    const receipts = await Promise.all([mutate(0,retry),mutate(0,retry)]);
    assert.deepEqual(receipts[0],receipts[1]);
    assert.equal(receipts[0].item.queue.delivery,'queued');
    assert.equal(receipts[0].item.revision,toRetry.revision+1);
    const next = (await op('claim',null,replacement)).job;
    assert.equal(next.id,toRetry.id);
    assert.notEqual(next.claimToken,failed.claimToken);
    await op('reserve',next,replacement);
    assert.deepEqual(await op('failed-before-send',next,replacement),{accepted:false});
    await op('review',next,replacement);
    await assert.rejects(decision('retry-delivery',receipts[0].item),/before sending/);
    const feed = JSON.parse(await as(2,'select public.eco_get_spc_speed_board()'));
    assert.equal(feed.items.find(item=>item.id===lost.id)?.status,'lost');
    assert.equal(feed.items.find(item=>item.id===toRetry.id)?.delivery,'manual_review');
    assert.doesNotMatch(JSON.stringify(feed),/PRIVATE|Fixture Changed|claimToken|reference/);
    const reviewedNotSent = {...retry,action:'confirm-not-sent',expectedRevision:receipts[0].item.revision,requestId:randomUUID()};
    await assert.rejects(mutate(2,reviewedNotSent),/not found/);
    const reviewReceipts = await Promise.all([mutate(0,reviewedNotSent),mutate(0,reviewedNotSent)]);
    assert.deepEqual(reviewReceipts[0],reviewReceipts[1]);
    assert.equal(reviewReceipts[0].item.queue.delivery,'failed_before_send');
    assert.deepEqual(await op('claim',null,replacement),{job:null});
    assert.equal(await query(`select details->>'previousDelivery' from eco_private.commercial_enquiry_history where enquiry_id=${lit(toRetry.id)} and action='confirm-not-sent'`),'manual_review');
    await assert.rejects(as(1,'select public.eco_get_spc_speed_board()'),/denied/i);
  });

 }finally{if(started)await exec(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{env}).catch(()=>{});await rm(root,{recursive:true,force:true});}
});
