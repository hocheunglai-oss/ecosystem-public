-- NEW includes both untouched receipts and saved drafts. Archive selected members
-- through the same audited path as a single cancellation, in one transaction.
create function public.eco_cancel_draft_batch(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor eco_private.users:=eco_private.admin_writable_member();
  batch uuid; rid uuid; eid uuid; inbox uuid; ids uuid[]:='{}'; receipts uuid[]:='{}';
  prior eco_private.commercial_enquiry_mutations; draft eco_private.commercial_enquiries;
  item jsonb; original text; revision integer; result jsonb;
begin
  perform eco_private.inbox_live(p_input);
  perform eco_private.commercial_keys(p_input,array['dataMode','batchId','requestId','action','items']);
  batch:=eco_private.inbox_uuid(p_input,'batchId');
  rid:=eco_private.inbox_uuid(p_input,'requestId');
  if p_input->>'action' is distinct from 'cancel-drafts' or octet_length(p_input::text)>16384
    or jsonb_typeof(p_input->'items') is distinct from 'array' or jsonb_array_length(p_input->'items') not between 1 and 60
  then raise exception 'Invalid batch' using errcode='22023'; end if;

  perform 1 from eco_private.inbox_messages where email_batch=batch and owner_id=actor.id order by batch_position for update;
  if not found then raise exception 'Record not found' using errcode='PT404'; end if;
  select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
  if found then
    if prior.input<>p_input then raise exception 'Request payload conflict' using errcode='PT409'; end if;
    return prior.result;
  end if;
  for item in select value from jsonb_array_elements(p_input->'items') loop
    perform eco_private.commercial_keys(item,array['id','inboxId','expectedRevision']);
    eid:=eco_private.inbox_uuid(item,'id');
    inbox:=eco_private.inbox_uuid(item,'inboxId');
    if eid=any(ids) or inbox=any(receipts) then raise exception 'Duplicate entry' using errcode='22023'; end if;
    select raw_text into original from eco_private.inbox_messages
      where id=inbox and owner_id=actor.id and email_batch=batch and status='accepted';
    if not found then raise exception 'Review the current batch' using errcode='PT409'; end if;
    select * into draft from eco_private.commercial_enquiries where inbox_id=inbox for update;
    if found then
      if draft.id<>eid or draft.owner_id<>actor.id or draft.status<>'draft' or draft.disposition<>'open'
        or to_jsonb(draft.revision) is distinct from item->'expectedRevision'
      then raise exception 'Enquiry revision conflict' using errcode='PT409'; end if;
      revision:=draft.revision;
    else
      if item->'expectedRevision' is distinct from '0'::jsonb then
        raise exception 'Enquiry revision conflict' using errcode='PT409';
      end if;
      -- Preserve the exact source, without treating any inferred values as reviewed.
      result:=public.eco_mutate_commercial_enquiry(jsonb_build_object(
        'dataMode','live','requestId',gen_random_uuid(),'action','save','id',eid,'expectedRevision',0,
        'source',jsonb_build_object('inboxId',inbox,'rawText',original,'parsed',null,'parserVersion',null),
        'reviewed','{"vessel":"","imo":"","eta":"","buyerId":null,"buyerText":null,"portId":null,
          "products":[],"remarks":"","rmk":false,"viscosity":[],"formattedText":"","warnings":[]}'::jsonb));
      revision:=(result#>>'{item,revision}')::integer;
    end if;
    perform public.eco_mutate_commercial_enquiry(jsonb_build_object('dataMode','live','requestId',gen_random_uuid(),
      'action','cancel','id',eid,'expectedRevision',revision));
    ids:=array_append(ids,eid);
    receipts:=array_append(receipts,inbox);
  end loop;
  update eco_private.inbox_messages set read_at=coalesce(read_at,clock_timestamp()) where id=any(receipts);
  result:=jsonb_build_object('requestId',rid,'ids',ids);
  insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result)
    values(actor.id,rid,ids[1],p_input,result);
  return result;
end;$$;
revoke all on function public.eco_cancel_draft_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_cancel_draft_batch(jsonb) to authenticated;
update eco_private.platform_versions set migration_head='20270102122708' where component='commercial-enquiries';
