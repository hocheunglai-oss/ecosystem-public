-- A reply is a control, never a second enquiry. Keep the reference even if Meta
-- delivers it first. A new owner of the same number cannot claim an old message.
create table eco_private.whatsapp_split_requests (
 id uuid primary key default gen_random_uuid(), source_id uuid not null, reply_id text not null,
 original_id text not null, sender_identity text not null, owner_id uuid,
 requested smallint not null check(requested=0 or requested between 2 and 60),
 received_at timestamptz not null, sequence bigint generated always as identity,
 resolved boolean not null default false, unique(source_id,reply_id)
);
alter table eco_private.whatsapp_split_requests enable row level security;
revoke all on eco_private.whatsapp_split_requests from public,anon,authenticated,service_role;
create index whatsapp_split_target on eco_private.whatsapp_split_requests
 (source_id,original_id,owner_id,sender_identity,received_at desc,sequence desc);

create function eco_private.pending_split(m eco_private.inbox_messages)
returns eco_private.whatsapp_split_requests language sql stable set search_path='' as $$
 select q.* from (
  select r.* from eco_private.whatsapp_split_requests r
  where m.channel='whatsapp' and m.email_batch is null and m.status='accepted'
   and (r.source_id,r.original_id,r.owner_id,r.sender_identity)=(m.source_id,m.provider_message_id,m.owner_id,m.sender_identity)
   and r.received_at>=m.received_at
  order by r.received_at desc,r.sequence desc limit 1
 ) q where not q.resolved and not exists (
  select from eco_private.commercial_enquiries e where e.inbox_id=m.id and (e.status<>'draft' or e.disposition<>'open'));
$$;

create function public.eco_request_whatsapp_split(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s eco_private.inbox_sources; m eco_private.inbox_messages; r eco_private.whatsapp_split_requests;
 route record; sender text; original text; reply text; stamp timestamptz; v_owner uuid; repeated boolean:=false;
begin
 perform eco_private.inbox_service();
 perform pg_advisory_xact_lock(1857,2026);
 lock table eco_private.inbox_sender_bindings in share mode;
 s:=eco_private.inbox_source(eco_private.inbox_uuid(p_input,'sourceId'));
 if s.channel<>'whatsapp' or s.provider<>'meta-whatsapp-cloud' or s.identity_namespace<>'meta-whatsapp-signed-v1'
  or (p_input->>'provider',p_input->>'accountId',p_input->>'destinationId',p_input->>'identityNamespace')
  is distinct from (s.provider,s.account_id,s.destination_id,s.identity_namespace)
 then raise exception 'WhatsApp source mismatch' using errcode='42501'; end if;
 sender:=eco_private.inbox_text(p_input,'senderIdentity',7,15);
 original:=eco_private.inbox_text(p_input,'replyTo',7,1024);
 reply:=eco_private.inbox_text(p_input,'messageId',7,1024);
 stamp:=eco_private.inbox_text(p_input,'receivedAt',20,40)::timestamptz;
 if not isfinite(stamp) or sender !~ '^[1-9][0-9]{6,14}$' or original=reply
  or original !~ '^wamid\.[A-Za-z0-9+/_=-]+$' or reply !~ '^wamid\.[A-Za-z0-9+/_=-]+$'
  or jsonb_typeof(p_input->'splitCount') is distinct from 'number' or p_input->>'splitCount' !~ '^(0|[2-9]|[1-5][0-9]|60)$'
 then raise exception 'Invalid WhatsApp reply' using errcode='22023'; end if;
 select * into r from eco_private.whatsapp_split_requests where source_id=s.id and reply_id=reply;
 if found then
  repeated:=true;
  if (r.original_id,r.sender_identity,r.received_at,r.requested) is distinct from (original,sender,stamp,(p_input->>'splitCount')::smallint)
  then raise exception 'Reply conflict' using errcode='PT409'; end if;
 else
  select * into route from eco_private.inbox_sender_resolution(s,sender);
  select * into m from eco_private.inbox_messages
   where (provider,account_id,destination_id,provider_message_id)=(s.provider,s.account_id,s.destination_id,original) for update;
  if stamp>=s.cutover_at and route.reason is null and (m.id is null or
   (m.source_id=s.id and m.owner_id=route.owner_id and m.sender_identity=sender and m.received_at<=stamp
    and m.email_batch is null and m.status='accepted' and not exists (
     select from eco_private.commercial_enquiries e where e.inbox_id=m.id and (e.status<>'draft' or e.disposition<>'open'))))
  then v_owner:=route.owner_id; end if;
  insert into eco_private.whatsapp_split_requests(source_id,reply_id,original_id,sender_identity,owner_id,requested,received_at)
   values(s.id,reply,original,sender,v_owner,(p_input->>'splitCount')::smallint,stamp) returning * into r;
  if v_owner is not null and m.id is not null and (eco_private.pending_split(m)).id=r.id then
   -- Surface the original even on a later page; retain its delivery date for ETA.
   update eco_private.inbox_messages set read_at=null,dismissed_at=null,ingested_at=clock_timestamp() where id=m.id;
  end if;
 end if;
 return jsonb_build_object('id',r.id,'status',case when r.owner_id is null then 'quarantined' else 'accepted' end,'duplicate',repeated);
end;$$;

create or replace function eco_private.inbox_item(p_row eco_private.inbox_messages) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_strip_nulls(jsonb_build_object('id',p_row.id,'providerMessageId',p_row.provider_message_id,'channel',p_row.channel,'sender',p_row.sender_display,'owner',p_row.owner_id,'rawText',p_row.raw_text,'subject',p_row.subject,'receivedAt',p_row.received_at,'read',p_row.read_at is not null,'dismissed',p_row.dismissed_at is not null,
  'batchId',p_row.email_batch,'batchSize',p_row.batch_size,'batchPosition',p_row.batch_position,
  'enquiryId',(select r.id from eco_private.commercial_enquiries r where r.inbox_id=p_row.id and r.owner_id=p_row.owner_id)))
  ||case when p_row.channel='whatsapp' and p_row.email_batch is null then
   (select jsonb_strip_nulls(jsonb_build_object('splitRequestId',r.id,'splitCount',r.requested)) from eco_private.pending_split(p_row) r)
   else '{}'::jsonb end;
$$;

-- Cover stale clients and a reply racing a confirmation. Ingestion and member
-- writes already share the same transaction lock.
create function eco_private.check_split_before_send() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from eco_private.inbox_messages m where m.id=new.inbox_id and (eco_private.pending_split(m)).id is not null)
 then raise exception 'Review multiple enquiries first' using errcode='PT409'; end if;
 return new;
end;$$;
create trigger pending_split_before_send before insert or update of status on eco_private.commercial_enquiries
 for each row when (new.inbox_id is not null and new.status='confirmed') execute function eco_private.check_split_before_send();

-- Keep the existing batch, Speed Board and one-message delivery contracts.
-- Only a split from a saved paste may have no external intake source.
alter table eco_private.inbox_messages
 add column split_parent uuid,
 alter column source_id drop not null,
 drop constraint inbox_messages_channel_check,
 drop constraint email_batch_shape,
 add constraint inbox_messages_channel_check check (
  (channel in ('email','whatsapp') and source_id is not null) or
  (channel='manual' and source_id is null and provider='eco-manual' and split_parent is not null)),
 add constraint email_batch_shape check (
  (email_batch is null and split_parent is null and batch_position is null and batch_size is null) or
  (email_batch is not null and (channel='email' or split_parent is not null)
    and batch_position is not null and batch_size is not null
    and batch_size between 2 and 60 and batch_position between 1 and batch_size));
create unique index inbox_split_once on eco_private.inbox_messages(split_parent,batch_position) where split_parent is not null;

create or replace function public.eco_get_email_batch(p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.current_member(); items jsonb;
begin
 select jsonb_agg(jsonb_build_object('inboxId',m.id,'rawText',m.raw_text,'receivedAt',m.received_at,
   'multiple',m.split_parent is not null,'record',case when e.id is not null then eco_private.commercial_detail(e) end) order by m.batch_position)
 into items from eco_private.inbox_messages m left join eco_private.commercial_enquiries e on e.inbox_id=m.id
 where m.email_batch=p_batch and m.owner_id=actor.id and m.status='accepted'
   and (e.id is null or (e.owner_id=actor.id and e.status='draft' and e.disposition='open'));
 if items is null then raise exception 'No outstanding enquiries' using errcode='PT404'; end if;
 return jsonb_build_object('ownerId',actor.id,'batchId',p_batch,'items',items);
end;$$;

create function public.eco_split_enquiry(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 actor eco_private.users:=eco_private.admin_writable_member();
 e eco_private.commercial_enquiries; m eco_private.inbox_messages; r eco_private.whatsapp_split_requests;
 prior eco_private.commercial_enquiry_mutations; rid uuid; eid uuid; batch uuid:=gen_random_uuid();
 n integer; i integer; part text; parts text[]; result jsonb;
begin
 perform eco_private.inbox_live(p_input);
 perform eco_private.commercial_keys(p_input,array['action','dataMode','requestId','id','expectedRevision','splitRequestId','parts']);
 rid:=eco_private.inbox_uuid(p_input,'requestId');
 eid:=eco_private.inbox_uuid(p_input,'id');
 if p_input->>'action' is distinct from 'split' or octet_length(p_input::text)>131072
  or jsonb_typeof(p_input->'parts') is distinct from 'array'
 then raise exception 'Invalid split' using errcode='22023'; end if;
 select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
 if found then
  if prior.input=p_input then return prior.result; end if;
  raise exception 'Split conflict' using errcode='PT409';
 end if;
 select * into e from eco_private.commercial_enquiries where id=eid and owner_id=actor.id for update;
 if not found or e.status<>'draft' or e.disposition<>'open' or to_jsonb(e.revision) is distinct from p_input->'expectedRevision'
  or exists(select from eco_private.commercial_enquiry_queue where enquiry_id=e.id)
  or exists(select from eco_private.whatsapp_deliveries where enquiry_id=e.id)
 then raise exception 'Draft changed' using errcode='PT409'; end if;
 if e.inbox_id is not null then
  select * into m from eco_private.inbox_messages where id=e.inbox_id and owner_id=actor.id and status='accepted' for update;
  if not found or m.email_batch is not null then raise exception 'Cannot split a batch' using errcode='PT409'; end if;
  r:=eco_private.pending_split(m);
 end if;
 if r.id::text is distinct from p_input->>'splitRequestId' then raise exception 'Reply changed' using errcode='PT409'; end if;
 n:=jsonb_array_length(p_input->'parts');
 if n=0 and r.id is not null then
  result:=jsonb_build_object('kept',true);
 else
  if n not between 2 and 60 or (r.requested>0 and r.requested<>n)
   or exists(select from jsonb_array_elements(p_input->'parts') v where jsonb_typeof(v)<>'string')
  then raise exception 'Check the count' using errcode='22023'; end if;
  parts:=array(select jsonb_array_elements_text(p_input->'parts'));
  if array_to_string(parts,'') is distinct from coalesce(e.working_text,e.source->>'rawText')
  then raise exception 'Source changed' using errcode='PT409'; end if;
  -- Archive the unsent original and create all outstanding rows in one transaction.
  perform public.eco_mutate_commercial_enquiry(jsonb_build_object('action','cancel','dataMode','live',
   'id',e.id,'expectedRevision',e.revision,'requestId',gen_random_uuid()));
  for i in 1..n loop
   part:=parts[i];
   if btrim(part,E' \t\r\n')='' then raise exception 'Empty enquiry' using errcode='22023'; end if;
   insert into eco_private.inbox_messages(source_id,provider,account_id,destination_id,provider_message_id,fingerprint,content_hash,
    channel,sender_identity,sender_display,owner_id,status,raw_text,received_at,read_at,split_parent,email_batch,batch_position,batch_size)
   values(m.source_id,coalesce(m.provider,'eco-manual'),coalesce(m.account_id,actor.id::text),coalesce(m.destination_id,'eco'),
    'eco:split:'||batch||':'||i,encode(sha256(convert_to(batch||':'||i,'UTF8')),'hex'),encode(sha256(convert_to(part,'UTF8')),'hex'),
    coalesce(m.channel,'manual'),coalesce(m.sender_identity,actor.id::text),coalesce(m.sender_display,actor.display_name),
    actor.id,'accepted',part,coalesce(m.received_at,e.created_at),clock_timestamp(),e.id,batch,i,n);
  end loop;
  result:=jsonb_build_object('batchId',batch,'size',n);
 end if;
 if r.id is not null then update eco_private.whatsapp_split_requests set resolved=true where id=r.id; end if;
 insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result)
 values(actor.id,rid,e.id,p_input,result);
 return result;
end;$$;

revoke all on function eco_private.pending_split(eco_private.inbox_messages),eco_private.check_split_before_send(),
 public.eco_request_whatsapp_split(jsonb),public.eco_split_enquiry(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_request_whatsapp_split(jsonb) to service_role;
grant execute on function public.eco_split_enquiry(jsonb) to authenticated;
update eco_private.platform_versions set migration_head='20270101095000'
 where component in ('enquiry-inbox','commercial-enquiries');
