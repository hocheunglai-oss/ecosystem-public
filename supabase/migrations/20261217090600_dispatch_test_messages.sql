-- Operator-only transport checks. No trade, inbox item, supplier-board entry or user action.
-- Only a database operator can stage a check. There is no client-supplied message body.
create table eco_private.whatsapp_dispatch_checks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  ordinal integer not null check (ordinal between 1 and 5),
  unique (run_id, ordinal),
  centre text not null check (centre='singapore'),
  owner_id uuid not null,
  group_name text not null check (group_name ~* '\mTEST\M'),
  route_enabled_at timestamptz not null,
  device_issued_at timestamptz not null,
  queued_at timestamptz not null default statement_timestamp(),
  claim_token uuid,
  claimed_at timestamptz,
  reserved_at timestamptz,
  finished_at timestamptz,
  outcome text check (outcome in ('sent','review','failed-before-send','expired')),
  check ((finished_at is null) = (outcome is null))
);
alter table eco_private.whatsapp_dispatch_checks enable row level security;
revoke all on eco_private.whatsapp_dispatch_checks from public,anon,authenticated,service_role;
create index whatsapp_checks_open on eco_private.whatsapp_dispatch_checks(centre,queued_at,ordinal) where finished_at is null;

-- Called only under the normal dispatcher lock, after device authentication.
-- Re-check the actual route before both claim and reservation. Never reclaim a check.
create function eco_private.dispatch_check(p_device eco_private.whatsapp_dispatchers, p_action text,
  p_enquiry uuid, p_claim uuid, stamp timestamptz) returns jsonb
language plpgsql set search_path='' as $$
declare
  item eco_private.whatsapp_dispatch_checks;
  denied jsonb:=case when p_action='claim' then '{"job":null}' else '{"accepted":false}' end;
begin
  if p_action='claim' then
    select * into item from eco_private.whatsapp_dispatch_checks
    where centre=p_device.centre and device_issued_at=p_device.issued_at and finished_at is null
      and claimed_at is null and queued_at between stamp-interval '3 minutes' and stamp
    order by queued_at,ordinal limit 1 for update;
  else
    select * into item from eco_private.whatsapp_dispatch_checks
    where centre=p_device.centre and device_issued_at=p_device.issued_at and id=p_enquiry and claim_token=p_claim for update;
  end if;
  if not found then return denied; end if;
  if item.finished_at is not null then return jsonb_build_object('accepted',item.outcome=p_action); end if;
  if p_action in ('review','failed-before-send','sent') then
    if (p_action='sent' and item.reserved_at is null) or
       (p_action='failed-before-send' and item.reserved_at is not null) then return denied; end if;
    update eco_private.whatsapp_dispatch_checks set outcome=p_action, finished_at=stamp where id=item.id;
    return '{"accepted":true}';
  end if;
  if item.reserved_at is not null or item.queued_at<stamp-interval '3 minutes'
     or item.claimed_at<stamp-interval '45 seconds' then return denied; end if;
  perform 1 from eco_private.whatsapp_routes r join eco_private.users u on u.id=r.owner_id
  where r.centre=item.centre and r.owner_id=item.owner_id and r.enabled_at=item.route_enabled_at
    and r.group_name=item.group_name and r.group_name ~* '\mTEST\M'
    and u.is_active and u.activated_at is not null and u.deleted_at is null and u.access_hold_request is null
    and not exists(select 1 from eco_private.whatsapp_routes other where other.centre=r.centre
      and other.owner_id<>r.owner_id and lower(trim(other.group_name))=lower(trim(r.group_name)))
  for share of r,u;
  if not found then
    update eco_private.whatsapp_dispatch_checks set outcome='expired',finished_at=stamp where id=item.id;
    return denied;
  end if;
  if p_action='reserve' then
    update eco_private.whatsapp_dispatch_checks set reserved_at=stamp where id=item.id;
    return '{"accepted":true,"sendWindowMs":10000}';
  end if;
  update eco_private.whatsapp_dispatch_checks set claimed_at=stamp,claim_token=gen_random_uuid()
    where id=item.id returning * into item;
  return jsonb_build_object('job',jsonb_build_object('id',item.id,'claimToken',item.claim_token,
    'groupName',item.group_name,'event','diagnostic','ordinal',item.ordinal));
end;
$$;
revoke all on function eco_private.dispatch_check(eco_private.whatsapp_dispatchers,text,uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;

-- Keep business work first. A live test holds the same single-device slot as a trade.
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
    update eco_private.whatsapp_dispatch_checks set finished_at=stamp,
      outcome=case when reserved_at is null then 'expired' else 'review' end
    where centre=device.centre and finished_at is null and (
      (claimed_at is null and queued_at<stamp-interval '3 minutes') or
      coalesce(reserved_at,claimed_at)<stamp-interval '45 seconds');
    if exists(select 1 from eco_private.whatsapp_dispatch_checks
      where centre=device.centre and finished_at is null and claimed_at is not null) then
      return '{"job":null}'::jsonb;
    end if;
    select j.* into job from eco_private.whatsapp_deliveries j
      where j.centre=device.centre and j.status='queued' and coalesce(j.bundle_position,1)=1
      order by j.updated_at,j.enquiry_id limit 1 for update;
    if not found then return eco_private.dispatch_check(device,p_action,null,null,stamp); end if;
  else
    select * into job from eco_private.whatsapp_deliveries
      where centre=device.centre and enquiry_id=p_enquiry and claim_token=p_claim and coalesce(bundle_position,1)=1 for update;
    if not found then return eco_private.dispatch_check(device,p_action,p_enquiry,p_claim,stamp); end if;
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

update eco_private.platform_versions set migration_head='20261217090600' where component='whatsapp-dispatch';
