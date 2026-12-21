-- A failed-before-send acknowledgement is safe only before reservation. Keep the
-- old claim token during backoff for idempotent acknowledgements, never for sending.
-- Expired leases clear their token and keep the existing recovery rules.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
     $a$and j.status='queued' and coalesce(j.bundle_position,1)=1$a$,
     $b$and j.status='queued' and coalesce(j.bundle_position,1)=1
        and (j.claim_token is null or j.updated_at +
          case when j.attempts=1 then interval '5 seconds' else interval '15 seconds' end <= stamp)$b$),
    ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
     $a$p_action='failed-before-send' and job.status='failed_before_send'$a$,
     $b$p_action='failed-before-send' and job.status in ('queued','failed_before_send')$b$),
    ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
     $a$set status='failed_before_send',lease_until=null,updated_at=stamp$a$,
     $b$set status=case when job.attempts<3 then 'queued' else 'failed_before_send' end,
        lease_until=null,updated_at=stamp$b$),
    ('eco_private.commercial_summary(eco_private.commercial_enquiries)',
     $a$jsonb_build_object('delivery',d.status)$a$,
     $b$jsonb_build_object('delivery',d.status) ||
         case when d.status='queued' and d.claim_token is not null
           then jsonb_build_object('retry',d.attempts) else '{}'::jsonb end$b$)
  ) as changes(signature,original,replacement)
  loop
    definition:=pg_get_functiondef(patch.signature::regprocedure);
    if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
      raise exception 'Unexpected delivery definition for %',patch.signature;
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;
end;
$migration$;

-- Terminal deliveries no longer have a bundle_id. The email links the records,
-- and the original confirmation receipt distinguishes bulk from individual sends.
create index commercial_batch_receipt on eco_private.commercial_enquiry_mutations(actor_id,(input->>'batchId'))
  where input->>'action'='confirm-batch';

create function public.eco_sent_email_batch(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor eco_private.users:=eco_private.admin_writable_member();
  batch uuid; rid uuid; operation text:=p_input->>'action';
  prior eco_private.commercial_enquiry_mutations;
  rows jsonb; target jsonb; item jsonb; result jsonb;
  ids uuid[]:='{}'; bundle uuid:=gen_random_uuid(); last_position integer:=0;
begin
  perform eco_private.inbox_live(p_input);
  batch:=eco_private.inbox_uuid(p_input,'batchId');
  if operation='read-batch' then
    perform eco_private.commercial_keys(p_input,array['dataMode','batchId','action']);
  else
    perform eco_private.commercial_keys(p_input,array['dataMode','batchId','requestId','action','items']);
    rid:=eco_private.inbox_uuid(p_input,'requestId');
    if coalesce(operation,'') not in ('retry-batch','cancel-batch') or jsonb_typeof(p_input->'items') is distinct from 'array'
      or jsonb_array_length(p_input->'items') not between 1 and 60 or octet_length(p_input::text)>16384 then
      raise exception 'Invalid batch' using errcode='22023';
    end if;
    -- Serialize duplicate decisions and read eligibility after obtaining the locks.
    perform 1 from eco_private.inbox_messages where email_batch=batch and owner_id=actor.id order by batch_position for update;
    if not found then raise exception 'Batch unavailable' using errcode='PT404'; end if;
    select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
    if found then
      if prior.input<>p_input then raise exception 'Request payload conflict' using errcode='PT409';end if;
      return prior.result;
    end if;
    perform 1 from eco_private.inbox_messages m join eco_private.commercial_enquiries e on e.inbox_id=m.id
      join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
      where m.email_batch=batch and m.owner_id=actor.id and e.owner_id=actor.id and d.owner_id=actor.id
        and e.id::text in (select v->>'id' from jsonb_array_elements(p_input->'items') v)
      order by m.batch_position for update of e,d;
  end if;

  select jsonb_agg(eco_private.commercial_summary(e) || jsonb_build_object('canResend',
      d.status='failed_before_send' and d.event='created'
      and exists(select 1 from eco_private.commercial_enquiry_mutations r
        where r.actor_id=actor.id and r.input->>'action'='confirm-batch' and r.input->>'batchId'=batch::text
          and (r.result->'ids') ? e.id::text)
      and not exists(select 1 from eco_private.commercial_enquiry_history h
        where h.enquiry_id=e.id and h.action in ('amend','reoffer'))
      and exists(select 1 from eco_private.whatsapp_routes r where r.owner_id=actor.id and r.centre=d.centre
        and r.enabled_at=d.route_enabled_at and r.group_name=d.group_name))
    order by m.batch_position) into rows
  from eco_private.inbox_messages m join eco_private.commercial_enquiries e on e.inbox_id=m.id
    join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
  where m.email_batch=batch and m.owner_id=actor.id and m.status='accepted'
    and e.owner_id=actor.id and e.status='confirmed' and e.disposition='open' and e.port->>'countryCode'='SG'
    and d.owner_id=actor.id and d.centre='singapore' and d.status<>'withdrawn'
    and not exists(select 1 from eco_private.fixture_bookings f where f.enquiry_id=e.id);
  if operation='read-batch' then
    if rows is null then raise exception 'Batch unavailable' using errcode='PT404'; end if;
    return jsonb_build_object('ownerId',actor.id,'batchId',batch,'items',rows);
  end if;

  -- No inferred recipients. Only the reviewed, ordered selection can be changed.
  -- Reuse the individual revision, routing, history and audit checks atomically.
  for item in select value from jsonb_array_elements(p_input->'items') loop
    perform eco_private.commercial_keys(item,array['id','expectedRevision']);
    select v into target from jsonb_array_elements(rows) v where v->>'id'=item->>'id';
    if not found or (target->>'batchPosition')::integer<=last_position
      or (operation='retry-batch' and target->'canResend' is distinct from 'true'::jsonb)
      or (operation='cancel-batch' and coalesce(target#>>'{queue,delivery}','') not in ('sent','failed_before_send')) then
      raise exception 'Review the current batch again' using errcode='PT409';
    end if;
    last_position:=(target->>'batchPosition')::integer;
    perform public.eco_mutate_commercial_enquiry(item||jsonb_build_object(
      'dataMode','live','requestId',gen_random_uuid(),
      'action',case when operation='retry-batch' then 'retry-delivery' else 'cancel' end));
    ids:=array_append(ids,(target->>'id')::uuid);
  end loop;
  if operation='retry-batch' and cardinality(ids)>1 then
    update eco_private.whatsapp_deliveries d set bundle_id=bundle,bundle_position=x.n
      from unnest(ids) with ordinality x(id,n) where d.enquiry_id=x.id and d.owner_id=actor.id
        and d.status='queued' and d.bundle_id is null;
    if (select count(*) from eco_private.whatsapp_deliveries where bundle_id=bundle)<>cardinality(ids) then
      raise exception 'Review the current batch again' using errcode='PT409';
    end if;
  end if;
  result:=jsonb_build_object('requestId',rid,'ids',ids);
  insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result)
    values(actor.id,rid,ids[1],p_input,result);
  return result;
end;$$;
revoke all on function public.eco_sent_email_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_sent_email_batch(jsonb) to authenticated;
update eco_private.platform_versions set migration_head='20261221094136'
  where component in ('commercial-enquiries','whatsapp-dispatch');
