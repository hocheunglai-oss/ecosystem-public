-- Compare an amendment with the last version delivered to the buyer's group.
-- Return only the same operational fields that are allowed on the supplier board.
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
    select e.id,e.revision,e.updated_at,e.confirmed_at,e.owner_id,e.owner_name,e.disposition
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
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
    select b.*,md5(concat_ws('|',revision,delivery,trade_status,can_reply,owner_name)) k from board b
  ), summary as (
    select md5(coalesce(string_agg(id::text||k,',' order by updated_at desc,id desc),'')) token from keyed
  )
  select case
    when p_ids is null and s.token=p_token then jsonb_build_object('token',s.token)
    when p_ids is null and p_token is not null then jsonb_build_object('token',s.token,'index',coalesce((
      select jsonb_agg(jsonb_build_array(id,k) order by updated_at desc,id desc) from keyed),'[]'))
    else jsonb_build_object('token',s.token,'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'key',b.k,'revision',b.revision,'buyerTrader',b.owner_name,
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

update eco_private.platform_versions set migration_head='20261215050807'
  where component in ('commercial-enquiries','whatsapp-dispatch');
