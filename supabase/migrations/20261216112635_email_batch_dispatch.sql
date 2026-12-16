-- Link receipts by the original Graph message, never by sender, name or ETA.
alter table eco_private.inbox_messages
  add column email_batch uuid,
  add column batch_position smallint,
  add column batch_size smallint,
  add constraint email_batch_shape check (
    (email_batch is null and batch_position is null and batch_size is null) or
    (email_batch is not null and channel='email' and batch_position is not null and batch_size is not null
      and batch_size between 2 and 60 and batch_position between 1 and batch_size));
create unique index email_batch_order on eco_private.inbox_messages(email_batch,batch_position)
  where email_batch is not null;

-- Recover the existing ordinal manifests without changing any receipt IDs.
with members as materialized (
  select id,source_id,
    case when provider_message_id like 'eco:email:%' then split_part(provider_message_id,':',3)
      else encode(sha256(convert_to(provider_message_id,'UTF8')),'hex') end digest,
    case when provider_message_id ~ '^eco:email:[a-f0-9]{64}:[0-9]{1,2}$'
      then split_part(provider_message_id,':',4)::integer else 1 end pos
  from eco_private.inbox_messages where channel='email'
), batches as materialized (
  select source_id,digest,gen_random_uuid() batch_id,count(*) n from members
  group by source_id,digest having count(*) between 2 and 60 and count(distinct pos)=count(*) and min(pos)=1 and max(pos)=count(*)
)
update eco_private.inbox_messages m set email_batch=b.batch_id,batch_position=x.pos,batch_size=b.n
  from members x join batches b using(source_id,digest) where m.id=x.id;

-- One Graph delivery, one transaction. The first receipt keeps the provider ID
-- for existing lookup/checkpoint callers. No separate copy of the body is kept.
create or replace function public.eco_ingest_email_batch(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s eco_private.inbox_sources;
 items jsonb := p_input->'items';
 base jsonb;
 n integer;
 total_bytes integer := 0;
 original_id text;
 child_prefix text;
 first_receipt jsonb;
 receipt jsonb;
 first_owner uuid;
 item_owner uuid;
 batch_id uuid := gen_random_uuid();
begin
 perform eco_private.inbox_service();
 perform eco_private.admin_check_keys(p_input,array['sourceId','leaseToken','provider','accountId','destinationId',
  'messageId','senderIdentity','identityNamespace','identityVerified','receivedAt','subject','items']);
 if jsonb_typeof(items) is distinct from 'array' then
  raise exception 'Invalid inbox batch' using errcode='22023';
 end if;
 n := jsonb_array_length(items);
 if n not between 1 and 60 then raise exception 'Invalid inbox batch' using errcode='22023'; end if;
 for i in 0..n-1 loop
  if jsonb_typeof(items->i)<>'string' or (items->>i) !~ '[^[:space:]]' then
   raise exception 'Invalid inbox text' using errcode='22023';
  end if;
  total_bytes := total_bytes + octet_length(items->>i);
  if total_bytes>120000 then raise exception 'Invalid inbox batch size' using errcode='22023'; end if;
 end loop;

 original_id := eco_private.inbox_text(p_input,'messageId',1,1024);
 -- Colons are outside Graph's base64 alphabet. Keep ordinal keys independent
 -- of content so changed items conflict with the existing receipt fingerprint.
 if original_id like 'eco:email:%' then raise exception 'Invalid inbox message ID' using errcode='22023'; end if;
 child_prefix := 'eco:email:' || encode(sha256(convert_to(original_id,'UTF8')),'hex') || ':';
 base := p_input - 'items';

 -- Match eco_ingest_enquiry's lock order. Hold both locks across all receipts.
 perform pg_advisory_xact_lock(1857,2026);
 s := eco_private.inbox_source(eco_private.inbox_uuid(p_input,'sourceId'));
 if s.channel<>'email' then raise exception 'Inbox source mismatch' using errcode='42501'; end if;
 perform eco_private.inbox_fence(s,p_input);

 for i in 1..n loop
  receipt := public.eco_ingest_enquiry(base || jsonb_build_object(
   'messageId',case when i=1 then original_id else child_prefix || i end,
   'rawText',items->>(i-1)));
  select owner_id into strict item_owner from eco_private.inbox_messages
   where id=(receipt->>'id')::uuid and source_id=s.id and channel='email';
  if n>1 then
   update eco_private.inbox_messages set email_batch=batch_id,batch_position=i,batch_size=n
    where id=(receipt->>'id')::uuid and email_batch is null;
  end if;
  if i=1 then
   first_receipt := receipt;
   first_owner := item_owner;
  elsif item_owner is distinct from first_owner
     or (receipt - 'id') is distinct from (first_receipt - 'id') then
   -- Never mix fresh and duplicate rows, owners, or quarantine outcomes.
   raise exception 'Inbox delivery conflict' using errcode='PT409';
  end if;
 end loop;

 -- The bounded set of indexed ordinal keys is the manifest. Also reject
 -- omitted trailing receipts, including a retry reduced to a single item.
 if exists(select 1 from eco_private.inbox_messages
  where provider=s.provider and account_id=s.account_id and destination_id=s.destination_id
   and provider_message_id=any(array(select child_prefix || i from generate_series(n+1,60) i))) then
  raise exception 'Inbox delivery conflict' using errcode='PT409';
 end if;
 perform eco_private.inbox_fence(s,p_input);
 return first_receipt || jsonb_build_object('itemCount',n);
end;$$;

create or replace function eco_private.commercial_summary(r eco_private.commercial_enquiries) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',r.id,'reference','ECO-'||lpad(r.reference_number::text,greatest(8,length(r.reference_number::text)),'0'),
    'ownerId',r.owner_id,'ownerName',r.owner_name,'revision',r.revision,'status',r.status,
    'vessel',r.reviewed->'vessel','imo',r.reviewed->'imo','eta',r.reviewed->'eta','products',r.reviewed->'products','port',r.port,
    'queue',(select jsonb_build_object('status',q.status,'queuedAt',q.queued_at)
       ||case when d.enquiry_id is null or d.status='withdrawn' then '{}'::jsonb else jsonb_build_object('delivery',d.status) end
       from eco_private.commercial_enquiry_queue q left join eco_private.whatsapp_deliveries d using(enquiry_id) where q.enquiry_id=r.id),
    'createdAt',r.created_at,'updatedAt',r.updated_at,'confirmedAt',r.confirmed_at)
    ||coalesce((select jsonb_build_object('batchId',m.email_batch,'batchSize',m.batch_size,'batchPosition',m.batch_position)
      from eco_private.inbox_messages m where m.id=r.inbox_id and m.owner_id=r.owner_id and m.email_batch is not null),'{}'::jsonb)
    ||coalesce((select jsonb_build_object('fixture',eco_private.fixture_assignment(f))
      from eco_private.fixture_bookings f where f.enquiry_id=r.id and r.owner_id=auth.uid()),'{}'::jsonb)
    ||case when r.disposition='open' then '{}'::jsonb else jsonb_strip_nulls(jsonb_build_object('outcome',r.disposition,'lostReason',r.lost_reason)) end;
$$;
create or replace function eco_private.inbox_item(p_row eco_private.inbox_messages) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_strip_nulls(jsonb_build_object('id',p_row.id,'providerMessageId',p_row.provider_message_id,'channel',p_row.channel,'sender',p_row.sender_display,'owner',p_row.owner_id,'rawText',p_row.raw_text,'subject',p_row.subject,'receivedAt',p_row.received_at,'read',p_row.read_at is not null,'dismissed',p_row.dismissed_at is not null,
   'batchId',p_row.email_batch,'batchSize',p_row.batch_size,'batchPosition',p_row.batch_position,
   'enquiryId',(select r.id from eco_private.commercial_enquiries r where r.inbox_id=p_row.id and r.owner_id=p_row.owner_id)));
$$;

-- Read the whole outstanding set even if the inbox or drafts span multiple pages.
create function public.eco_get_email_batch(p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.current_member(); items jsonb;
begin
 if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
  raise exception 'Preview is read only' using errcode='42501';
 end if;
 select jsonb_agg(jsonb_build_object('inboxId',m.id,'rawText',m.raw_text,'receivedAt',m.received_at,
   'record',case when e.id is not null then eco_private.commercial_detail(e) end) order by m.batch_position)
 into items from eco_private.inbox_messages m left join eco_private.commercial_enquiries e on e.inbox_id=m.id
 where m.email_batch=p_batch and m.owner_id=actor.id and m.status='accepted'
   and (e.id is null or (e.owner_id=actor.id and e.status='draft' and e.disposition='open'));
 if items is null then raise exception 'No outstanding enquiries' using errcode='PT404'; end if;
 return jsonb_build_object('ownerId',actor.id,'batchId',p_batch,'items',items);
end;$$;

alter table eco_private.whatsapp_deliveries add column bundle_id uuid, add column bundle_position smallint,
  add constraint delivery_bundle_shape check ((bundle_id is null)=(bundle_position is null) and bundle_position between 1 and 60);
create unique index delivery_bundle_order on eco_private.whatsapp_deliveries(bundle_id,bundle_position)
  where bundle_id is not null;
-- Followers share the leader's claim, send reservation, acknowledgement and lease.
drop index eco_private.whatsapp_deliveries_in_flight;
create unique index whatsapp_deliveries_in_flight on eco_private.whatsapp_deliveries(centre)
  where status in ('claimed','sending') and coalesce(bundle_position,1)=1;

create function public.eco_write_email_batch(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 actor eco_private.users:=eco_private.admin_writable_member();
 batch uuid; rid uuid; bundle uuid:=gen_random_uuid(); prior eco_private.commercial_enquiry_mutations;
 expected_ids uuid[]; requested_ids uuid[]; ids uuid[]:='{}'; item jsonb; result jsonb;
 sending boolean; route eco_private.whatsapp_routes;
begin
 perform eco_private.inbox_live(p_input);
 perform eco_private.commercial_keys(p_input,array['dataMode','batchId','requestId','action','items']);
 batch:=eco_private.inbox_uuid(p_input,'batchId');
 rid:=eco_private.inbox_uuid(p_input,'requestId');
 if coalesce(p_input->>'action','') not in ('save-batch','confirm-batch') or jsonb_typeof(p_input->'items') is distinct from 'array'
   or jsonb_array_length(p_input->'items') not between 2 and 60 or octet_length(p_input::text)>2000000 then
  raise exception 'Invalid batch' using errcode='22023';
 end if;
 sending:=p_input->>'action'='confirm-batch';
 perform 1 from eco_private.inbox_messages where email_batch=batch and owner_id=actor.id order by batch_position for update;
 if not found then raise exception 'Record not found' using errcode='PT404'; end if;
 select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
 if found then
  if prior.input<>p_input then raise exception 'Request payload conflict' using errcode='PT409';end if;
  return prior.result;
 end if;
 select array_agg(m.id order by m.batch_position) into expected_ids
 from eco_private.inbox_messages m left join eco_private.commercial_enquiries e on e.inbox_id=m.id
 where m.email_batch=batch and m.owner_id=actor.id and m.status='accepted'
   and (e.id is null or (e.owner_id=actor.id and e.status='draft' and e.disposition='open'));
 select array_agg((v#>>'{source,inboxId}')::uuid order by n) into requested_ids
 from jsonb_array_elements(p_input->'items') with ordinality x(v,n);
 if requested_ids is distinct from expected_ids then
  raise exception 'Review all outstanding enquiries in this email' using errcode='PT409';
 end if;
 if sending then
  select * into route from eco_private.whatsapp_routes where owner_id=actor.id and centre='singapore' and enabled_at is not null for share;
  if not found then raise exception 'WhatsApp route unavailable' using errcode='PT422'; end if;
 end if;
 for item in select value from jsonb_array_elements(p_input->'items') loop
  if item->>'action' is distinct from (case when sending then 'confirm' else 'save' end)
    or (item->>'requestId')::uuid=rid or exists(select 1 from eco_private.commercial_enquiry_mutations
      where actor_id=actor.id and request_id=(item->>'requestId')::uuid) then
   raise exception 'Invalid batch member' using errcode='22023';
  end if;
  result:=public.eco_mutate_commercial_enquiry(item);
  ids:=array_append(ids,(result#>>'{item,id}')::uuid);
  if sending and (jsonb_array_length(item#>'{reviewed,viscosity}')>1
    or (jsonb_array_length(item#>'{reviewed,viscosity}')=1 and not (item#>'{reviewed,products}' @> '[{"grade":"VLSFO"}]'::jsonb))) then
   raise exception 'Check VLSFO viscosity' using errcode='22023';
  end if;
  if sending and (result#>>'{item,port,countryCode}' is distinct from 'SG' or result#>>'{item,queue,delivery}' is distinct from 'queued') then
   raise exception 'Complete every Singapore enquiry first' using errcode='22023';
  end if;
 end loop;
 if sending then
  update eco_private.whatsapp_deliveries d set bundle_id=bundle,bundle_position=x.n
   from unnest(ids) with ordinality x(id,n) where d.enquiry_id=x.id and d.owner_id=actor.id
   and d.group_name=route.group_name and d.route_enabled_at=route.enabled_at and d.centre=route.centre;
  if (select count(*) from eco_private.whatsapp_deliveries where bundle_id=bundle)<>cardinality(ids) then
   raise exception 'WhatsApp route changed' using errcode='PT409';
  end if;
 end if;
 update eco_private.inbox_messages set read_at=coalesce(read_at,clock_timestamp()) where id=any(expected_ids);
 result:=jsonb_build_object('requestId',rid,'ids',ids);
 insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result)
 values(actor.id,rid,ids[1],p_input,result);
 return result;
end;$$;
revoke all on function public.eco_get_email_batch(uuid),public.eco_write_email_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_get_email_batch(uuid),public.eco_write_email_batch(jsonb) to authenticated;

-- Do not let an individual edit silently change the membership of a queued message.
-- Once a claim finishes, any explicit review, retry or amendment is per enquiry again.
create function eco_private.protect_bundle() returns trigger language plpgsql set search_path='' as $$
begin
 if new.status='withdrawn' or (new.status='queued' and new.attempts=0) then
  raise exception 'Wait for the batch delivery to finish' using errcode='PT409';
 end if;
 if new.status in ('sent','manual_review','failed_before_send') then
  new.bundle_id:=null; new.bundle_position:=null;
 end if;
 return new;
end;$$;
revoke all on function eco_private.protect_bundle() from public,anon,authenticated,service_role;
create trigger protect_delivery_bundle before update on eco_private.whatsapp_deliveries
 for each row when (old.bundle_id is not null) execute function eco_private.protect_bundle();

create or replace function public.eco_whatsapp_dispatch(p_token_hash text,p_action text,p_enquiry uuid default null,p_claim uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  device eco_private.whatsapp_dispatchers;
  job eco_private.whatsapp_deliveries;
  stamp timestamptz;
  token uuid:=gen_random_uuid();
begin
  if p_action is null or p_action not in ('heartbeat','claim','reserve','sent','review','failed-before-send') then
    raise exception 'Invalid dispatcher operation' using errcode='22023';
  end if;
  select d.* into device from eco_private.whatsapp_dispatchers d
  join eco_private.users u on u.id=d.owner_id
  join eco_private.whatsapp_routes r on r.centre=d.centre and r.owner_id=d.owner_id
  where d.token_hash=p_token_hash and d.issued_at>statement_timestamp()-interval '90 days'
    and r.may_connect and u.is_admin and u.is_active and u.activated_at is not null
    and u.deleted_at is null and u.access_hold_request is null
  for update of d;
  if not found then raise exception 'Dispatcher is not connected' using errcode='28000'; end if;
  stamp:=clock_timestamp();
  if p_action in ('heartbeat','claim') then
    if device.last_seen_at is null or device.last_seen_at<stamp-interval '1 minute' then
      update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre;
    end if;
    if p_action='heartbeat' then
      update eco_private.whatsapp_routes set enabled_at=stamp
        where centre=device.centre and owner_id=device.owner_id and may_connect and enabled_at is null;
      return jsonb_build_object('centre',device.centre);
    end if;
    update eco_private.whatsapp_deliveries set
      status=case when status='sending' or attempts>=4 then 'manual_review' else 'queued' end,
      claim_token=null,lease_until=null,updated_at=stamp
      where centre=device.centre and status in ('claimed','sending') and lease_until<=stamp;
    if exists(select 1 from eco_private.whatsapp_deliveries where centre=device.centre and status in ('claimed','sending')) then
      return '{"job":null}'::jsonb;
    end if;
    select j.* into job from eco_private.whatsapp_deliveries j
      where j.centre=device.centre and j.status='queued' and coalesce(j.bundle_position,1)=1
      order by j.updated_at,j.enquiry_id limit 1 for update;
    if not found then return '{"job":null}'::jsonb; end if;
  else
    select * into job from eco_private.whatsapp_deliveries
      where centre=device.centre and enquiry_id=p_enquiry and claim_token=p_claim and coalesce(bundle_position,1)=1 for update;
    if not found then return '{"accepted":false}'::jsonb; end if;
    if p_action='sent' and job.status='sent' or p_action='review' and job.status='manual_review' then
      return '{"accepted":true}'::jsonb;
    end if;
    if p_action='failed-before-send' and job.status='failed_before_send' then
      return '{"accepted":true}'::jsonb;
    end if;
    if job.status not in ('claimed','sending') or job.lease_until<=stamp then
      return '{"accepted":false}'::jsonb;
    end if;
    -- Only a worker that has never reserved this attempt can record a safe failure.
    if p_action='failed-before-send' and job.status='claimed' then
      update eco_private.whatsapp_deliveries set status='failed_before_send',lease_until=null,updated_at=stamp
        where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
      return '{"accepted":true}'::jsonb;
    end if;
    if p_action='sent' and job.status='sending' or p_action='review' then
      update eco_private.whatsapp_deliveries set status=case when p_action='sent' then 'sent' else 'manual_review' end,
        lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
      return '{"accepted":true}'::jsonb;
    end if;
    if p_action<>'reserve' or job.status<>'claimed' then return '{"accepted":false}'::jsonb; end if;
  end if;

  perform 1 from eco_private.whatsapp_routes r join eco_private.users u on u.id=r.owner_id
  where r.centre=job.centre and r.owner_id=job.owner_id and r.group_name=job.group_name and r.enabled_at=job.route_enabled_at
    and u.is_active and u.deleted_at is null and u.access_hold_request is null for share of r;
  if not found then
    update eco_private.whatsapp_deliveries set status='manual_review',lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
    if p_action='claim' then return '{"job":null}'::jsonb; end if;
    return '{"accepted":false}'::jsonb;
  end if;
  if p_action='reserve' then
    update eco_private.whatsapp_deliveries set status='sending',lease_until=stamp+interval '45 seconds',updated_at=stamp
      where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
    return jsonb_build_object('accepted',true,'sendWindowMs',10000);
  end if;
  update eco_private.whatsapp_deliveries set status='claimed',attempts=attempts+1,claim_token=token,lease_until=stamp+interval '90 seconds',updated_at=stamp
    where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
  if job.bundle_id is not null then
    -- Only this envelope is deliverable. Never fall back to its first vessel.
    return jsonb_build_object('job',jsonb_build_object('id',job.enquiry_id,'groupName',job.group_name,
      'claimToken',token,'event','created','vessel','','items',(
        select jsonb_agg(eco_private.board_message(e.reviewed) order by d.bundle_position)
        from eco_private.whatsapp_deliveries d join eco_private.commercial_enquiries e on e.id=d.enquiry_id
        where d.bundle_id=job.bundle_id)));
  end if;
  -- Only facts the buyer reviewed for delivery go to the device.
  return jsonb_build_object('job',(select jsonb_build_object(
    'id',j.id,'claimToken',token,'groupName',job.group_name,
    'reference','ECO-'||lpad(j.reference_number::text,greatest(8,length(j.reference_number::text)),'0'),
    'vessel',j.reviewed->'vessel','imo',j.reviewed->'imo','eta',j.reviewed->'eta','products',j.reviewed->'products',
    'rmk',j.reviewed->'rmk','viscosity',j.reviewed->'viscosity','event',job.event,
    'specialTerms',eco_private.whatsapp_special_terms(j.reviewed->>'remarks'),
    'previous',case when job.event='amend' then (
      select eco_private.board_message(h.details->'previousReview')
      from eco_private.commercial_enquiry_history h
      where h.enquiry_id=j.id and h.action='amend' and h.details->>'previousDelivery'='sent'
      order by h.revision desc limit 1
    ) end)
    from eco_private.commercial_enquiries j where j.id=job.enquiry_id));
end;
$$;

-- A successful STEM leaves the active list as soon as a supplier trader is assigned.
create or replace function public.eco_read_supplier_board(p_token text default null, p_ids uuid[] default null,
  p_reply uuid default null, p_revision integer default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.current_member(); result jsonb;
begin
  if not (actor.is_admin or actor.is_spc_trader)
    or exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if (p_token is not null and p_token !~ '^[0-9a-f]{32}$') or cardinality(p_ids)>50 then
    raise exception 'Invalid board query' using errcode='22023';
  end if;
  if p_reply is not null then
    select jsonb_build_object('group',r.group_name) into result
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    join eco_private.whatsapp_routes r on r.centre=q.centre and r.owner_id=e.owner_id
    left join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
    where e.id=p_reply and e.revision=p_revision and e.status='confirmed' and e.port->>'countryCode'='SG'
      and e.disposition='open'
      and not exists (select 1 from eco_private.fixture_bookings f where f.enquiry_id=e.id)
      and (d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name));
    return coalesce(result,'{"group":null}'::jsonb);
  end if;
  with recent as materialized (
    select e.id,e.revision,e.updated_at,e.confirmed_at,e.owner_id,e.owner_name,e.disposition,m.email_batch,m.batch_position
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    left join eco_private.inbox_messages m on m.id=e.inbox_id and m.owner_id=e.owner_id
    where e.status='confirmed' and e.port->>'countryCode'='SG'
      and not exists (select 1 from eco_private.fixture_bookings f where f.enquiry_id=e.id and f.deleted_at is not null)
    order by e.updated_at desc,e.id desc limit 250
  ), board as materialized (
    select e.*,d.status delivery,
      case when e.disposition<>'open' then e.disposition when f.cancelled_at is not null then 'cancelled'
        when f.id is not null then 'stem' else 'open' end trade_status,
      (e.disposition='open' and f.id is null and r.owner_id is not null and (d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name))) can_reply
    from recent e left join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
    left join eco_private.fixture_bookings f on f.enquiry_id=e.id
    left join eco_private.whatsapp_routes r on r.centre='singapore' and r.owner_id=e.owner_id
  ), keyed as materialized (
    select b.*,md5(concat_ws('|',revision,delivery,trade_status,can_reply,owner_name,email_batch,batch_position)) k from board b
  ), summary as (
    select md5(coalesce(string_agg(id::text||k,',' order by updated_at desc,id desc),'')) token from keyed
  )
  select case
    when p_ids is null and s.token=p_token then jsonb_build_object('token',s.token)
    when p_ids is null and p_token is not null then jsonb_build_object('token',s.token,'index',coalesce((
      select jsonb_agg(jsonb_build_array(id,k) order by updated_at desc,id desc) from keyed),'[]'))
    else jsonb_build_object('token',s.token,'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'key',b.k,'batchId',b.email_batch,'batchPosition',b.batch_position,'revision',b.revision,'buyerTrader',b.owner_name,
        'updatedAt',b.updated_at,'createdAt',b.confirmed_at,'delivery',b.delivery,'status',b.trade_status,'canReply',b.can_reply,
        'event',coalesce(h.action,'created'),'eventRevision',coalesce(h.revision,0),'message',eco_private.board_message(e.reviewed),
        'previous',eco_private.board_message(h.details->'previousReview')) order by b.updated_at desc,b.id desc)
      from keyed b join eco_private.commercial_enquiries e on e.id=b.id
      left join lateral (select action,revision,details from eco_private.commercial_enquiry_history
        where enquiry_id=b.id and action in ('amend','reoffer') order by revision desc limit 1) h on true
      where p_ids is null or b.id=any(p_ids)),'[]')) end into result from summary s;
  return result;
end;
$$;

update eco_private.platform_versions set migration_head='20261216112635'
  where component in ('commercial-enquiries','whatsapp-dispatch','enquiry-inbox');
