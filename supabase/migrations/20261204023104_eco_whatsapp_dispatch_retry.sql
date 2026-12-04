-- Distinguish known failures before submission from attempts requiring review.
-- Existing manual-review deliveries have no durable evidence of their last phase.
alter table eco_private.whatsapp_deliveries drop constraint whatsapp_deliveries_status_check,
  add check(status in ('queued','claimed','sending','sent','manual_review','withdrawn','failed_before_send'));
alter table eco_private.commercial_enquiry_history drop constraint commercial_enquiry_history_action_check,
  add check(action in ('save','confirm','amend','reoffer','postpone','cancel','lost','retry-delivery'));

create or replace function public.eco_mutate_commercial_enquiry(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor eco_private.users;
  row eco_private.commercial_enquiries;
  prior eco_private.commercial_enquiry_mutations;
  delivery eco_private.whatsapp_deliveries;
  eid uuid;
  rid uuid;
  expected integer;
  inbox uuid;
  action text;
  edits boolean;
  working text;
  v_port jsonb;
  previous_review jsonb;
  next_disposition text;
  result jsonb;
  details jsonb;
begin
  actor:=eco_private.admin_writable_member();
  perform eco_private.inbox_live(p_input);
  eid:=eco_private.inbox_uuid(p_input,'id');
  rid:=eco_private.inbox_uuid(p_input,'requestId');
  action:=p_input->>'action';
  if jsonb_typeof(p_input->'action') is distinct from 'string'
    or action not in ('save','confirm','amend','reoffer','postpone','cancel','lost','retry-delivery')
    or jsonb_typeof(p_input->'expectedRevision') is distinct from 'number'
    or p_input->>'expectedRevision' !~ '^(0|[1-9][0-9]{0,9})$'
    or (p_input->>'expectedRevision')::numeric>2147483646
    or octet_length(p_input::text)>131072 then
    raise exception 'Invalid enquiry operation' using errcode='22023';
  end if;
  expected:=(p_input->>'expectedRevision')::integer;
  edits:=action in ('save','confirm','amend','reoffer');
  if edits then
    if p_input ? 'workingText' then working:=eco_private.commercial_text(p_input,'workingText',20000);end if;
    v_port:=eco_private.commercial_validate((p_input-'workingText')
      ||jsonb_build_object('action',case when action='save' then 'save' else 'confirm' end));
  elsif action='lost' then
    perform eco_private.commercial_keys(p_input,array['dataMode','id','requestId','expectedRevision','action','lostReason']);
    if eco_private.commercial_text(p_input,'lostReason',160,1) not in (
      'MINIMUM MARGIN','CREDIT OR PAYMENT TERMS','COVERAGE (SUPPLIER NOT COVERED)',
      'COVERAGE (LIMITED BY CUSTOMER)','NOT TIMELY OFFERED','DOUBLE TRADING','T&C','UNKNOWN') then
      raise exception 'Choose a buyer lost reason' using errcode='22023';
    end if;
  else
    perform eco_private.commercial_keys(p_input,array['dataMode','id','requestId','expectedRevision','action']);
  end if;
  select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
  if found then
    if prior.input<>p_input then raise exception 'Request payload conflict' using errcode='PT409';end if;
    return prior.result;
  end if;

  select * into row from eco_private.commercial_enquiries where id=eid for update;
  if found then
    if row.owner_id<>actor.id then raise exception 'Record not found' using errcode='PT404';end if;
    if action='retry-delivery' and row.revision<>expected then
      -- A simultaneous retry may have committed while this request waited for the row.
      select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
      if found and prior.input=p_input then return prior.result; end if;
    end if;
    if row.revision<>expected or row.disposition in ('lost','cancelled') then
      raise exception 'Enquiry revision conflict' using errcode='PT409';
    end if;
    if edits and row.source<>p_input->'source' then
      raise exception 'Original enquiry source cannot change' using errcode='PT409';
    end if;
    previous_review:=row.reviewed;
    next_disposition:=row.disposition;
    if action in ('save','confirm') then
      if row.status<>'draft' then raise exception 'Enquiry revision conflict' using errcode='PT409';end if;
    else
      if action<>'cancel' and (row.status<>'confirmed' or row.port->>'countryCode' is distinct from 'SG')
        or action in ('amend','lost','postpone','retry-delivery') and row.disposition<>'open'
        or action='reoffer' and row.disposition<>'postponed'
        or exists(select 1 from eco_private.fixture_bookings where enquiry_id=row.id) then
        raise exception 'This enquiry action is no longer available' using errcode='PT409';
      end if;
      if action in ('amend','reoffer') and v_port->>'countryCode' is distinct from 'SG' then
        raise exception 'Choose Singapore for an SPC enquiry' using errcode='22023';
      end if;
      select * into delivery from eco_private.whatsapp_deliveries where enquiry_id=row.id for update;
      if delivery.status='sending' then
        raise exception 'Wait for the WhatsApp delivery to finish' using errcode='PT409';
      end if;
      if action='retry-delivery' then
        if delivery.status is distinct from 'failed_before_send' then
          raise exception 'Only a delivery that failed before sending can be retried' using errcode='PT409';
        end if;
        perform 1 from eco_private.whatsapp_routes r where r.centre=delivery.centre and r.owner_id=actor.id
          and r.group_name=delivery.group_name and r.enabled_at=delivery.route_enabled_at for share;
        if not found then raise exception 'The original WhatsApp route has changed' using errcode='PT409'; end if;
        update eco_private.whatsapp_deliveries set status='queued',attempts=0,claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id;
      elsif action in ('amend','reoffer') then
        if delivery.status='manual_review' then
          raise exception 'Review the previous WhatsApp delivery before sending again' using errcode='PT409';
        end if;
        if action='amend' and previous_review=p_input->'reviewed'
          and coalesce(working,row.working_text,row.source->>'rawText')=coalesce(row.working_text,row.source->>'rawText') then
          raise exception 'Change the enquiry before sending an amendment' using errcode='22023';
        end if;
        update eco_private.whatsapp_deliveries set
          event=case when status='sent' or event<>'created' then action else 'created' end,
          status='queued',attempts=0,claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id;
        next_disposition:='open';
      else
        next_disposition:=case action when 'cancel' then 'cancelled' when 'postpone' then 'postponed' else 'lost' end;
        update eco_private.whatsapp_deliveries set status='withdrawn',claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id and status in ('queued','claimed','failed_before_send');
      end if;
    end if;

    update eco_private.commercial_enquiries set
      reviewed=case when edits then p_input->'reviewed' else reviewed end,
      port=case when edits then v_port else port end,
      working_text=coalesce(working,working_text), revision=revision+1,
      status=case when action='confirm' then 'confirmed' else status end,
      updated_at=clock_timestamp(), confirmed_at=case when action='confirm' then clock_timestamp() else confirmed_at end,
      disposition=next_disposition, lost_reason=case when action='lost' then p_input->>'lostReason' end
      where id=eid returning * into row;
  else
    if expected<>0 or action not in ('save','confirm') then
      raise exception 'Enquiry revision conflict' using errcode='PT409';
    end if;
    inbox:=(p_input#>>'{source,inboxId}')::uuid;
    if inbox is not null then
      if not exists(select 1 from eco_private.inbox_messages where id=inbox and owner_id=actor.id and status='accepted'
        and raw_text=p_input#>>'{source,rawText}') then
        raise exception 'Owned inbox source required' using errcode='42501';
      end if;
      if exists(select 1 from eco_private.commercial_enquiries where inbox_id=inbox) then
        raise exception 'Inbox enquiry already exists' using errcode='PT409';
      end if;
    end if;
    insert into eco_private.commercial_enquiries(id,owner_id,owner_name,revision,status,source,reviewed,inbox_id,port,working_text,confirmed_at)
      values(eid,actor.id,actor.display_name,1,case when action='confirm' then 'confirmed' else 'draft' end,
        p_input->'source',p_input->'reviewed',inbox,v_port,working,case when action='confirm' then clock_timestamp() end)
      returning * into row;
  end if;
  if action='confirm' and row.port->>'countryCode'='SG' then
    insert into eco_private.commercial_enquiry_queue(enquiry_id,centre,queued_by) values(row.id,'singapore',actor.id);
  end if;

  details:=jsonb_build_object('revision',row.revision,'status',row.status,'portId',row.port->'id',
    'queued',row.status='confirmed' and coalesce(row.port->>'countryCode'='SG',false))||
    case when action in ('save','confirm') then '{}'::jsonb else jsonb_strip_nulls(jsonb_build_object(
      'outcome',row.disposition,'lostReason',row.lost_reason,'previousDelivery',delivery.status,'previousEvent',delivery.event)) end;
  insert into eco_private.commercial_enquiry_history(enquiry_id,actor_id,session_id,revision,action,details)
    values(row.id,actor.id,(auth.jwt()->>'session_id')::uuid,row.revision,action,details||
      case when action in ('amend','reoffer') then jsonb_build_object('previousReview',previous_review) else '{}'::jsonb end);
  insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
    values(actor.id,actor.display_name,row.id,case action when 'save' then 'commercial-enquiry-saved'
      when 'confirm' then 'commercial-enquiry-confirmed' else 'commercial-enquiry-'||action end,details-'lostReason');
  result:=jsonb_build_object('requestId',rid,'item',eco_private.commercial_detail(row));
  insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result) values(actor.id,rid,row.id,p_input,result);
  return result;
end;
$$;

create function eco_private.whatsapp_special_terms(remarks text) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(option order by position),'[]'::jsonb)
  from unnest(array['COQ REQUIRED','30D QUALITY TIME BAR','BIMCO TERMS']) with ordinality as terms(option,position)
  where exists(select 1 from regexp_split_to_table(upper(remarks),'[/\n]') as remark where trim(remark)=option);
$$;
revoke all on function eco_private.whatsapp_special_terms(text) from public,anon,authenticated,service_role;

create or replace function public.eco_whatsapp_dispatch(p_token_hash text,p_action text,p_enquiry uuid default null,p_claim uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  device eco_private.whatsapp_dispatchers;
  job eco_private.whatsapp_deliveries;
  stamp timestamptz;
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
      where j.centre=device.centre and j.status='queued'
      order by j.updated_at,j.enquiry_id limit 1 for update;
    if not found then return '{"job":null}'::jsonb; end if;
  else
    select * into job from eco_private.whatsapp_deliveries
      where centre=device.centre and enquiry_id=p_enquiry and claim_token=p_claim for update;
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
        where enquiry_id=job.enquiry_id;
      return '{"accepted":true}'::jsonb;
    end if;
    if p_action='sent' and job.status='sending' or p_action='review' then
      update eco_private.whatsapp_deliveries set status=case when p_action='sent' then 'sent' else 'manual_review' end,
        lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id;
      return '{"accepted":true}'::jsonb;
    end if;
    if p_action<>'reserve' or job.status<>'claimed' then return '{"accepted":false}'::jsonb; end if;
  end if;

  perform 1 from eco_private.whatsapp_routes r join eco_private.users u on u.id=r.owner_id
  where r.centre=job.centre and r.owner_id=job.owner_id and r.group_name=job.group_name and r.enabled_at=job.route_enabled_at
    and u.is_active and u.deleted_at is null and u.access_hold_request is null for share of r;
  if not found then
    update eco_private.whatsapp_deliveries set status='manual_review',lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id;
    if p_action='claim' then return '{"job":null}'::jsonb; end if;
    return '{"accepted":false}'::jsonb;
  end if;
  if p_action='reserve' then
    update eco_private.whatsapp_deliveries set status='sending',lease_until=stamp+interval '45 seconds',updated_at=stamp
      where enquiry_id=job.enquiry_id;
    return jsonb_build_object('accepted',true,'sendWindowMs',10000);
  end if;
  update eco_private.whatsapp_deliveries set status='claimed',attempts=attempts+1,claim_token=gen_random_uuid(),lease_until=stamp+interval '90 seconds',updated_at=stamp
    where enquiry_id=job.enquiry_id returning * into job;
  -- Only facts the buyer reviewed for delivery go to the device.
  return jsonb_build_object('job',(select jsonb_build_object(
    'id',j.id,'claimToken',job.claim_token,'groupName',job.group_name,
    'reference','ECO-'||lpad(j.reference_number::text,greatest(8,length(j.reference_number::text)),'0'),
    'vessel',j.reviewed->'vessel','imo',j.reviewed->'imo','eta',j.reviewed->'eta','products',j.reviewed->'products',
    'rmk',j.reviewed->'rmk','viscosity',j.reviewed->'viscosity','event',job.event,
    'specialTerms',eco_private.whatsapp_special_terms(j.reviewed->>'remarks'))
    from eco_private.commercial_enquiries j where j.id=job.enquiry_id));
end;
$$;

update eco_private.platform_versions set migration_head='20261204023104'
  where component in ('commercial-enquiries','whatsapp-dispatch');
