-- Offer rotation only after both the normal queue and operator checks are empty.
-- Older extensions ignore the hint and retain their existing 90-day lifetime.
do $migration$
declare
  definition text:=pg_get_functiondef('eco_private.dispatch_check(eco_private.whatsapp_dispatchers,text,uuid,uuid,timestamptz)'::regprocedure);
  needle text:='  if not found then return denied; end if;';
begin
  if array_length(string_to_array(definition,needle),1) is distinct from 2 then
    raise exception 'Unexpected dispatch check definition';
  end if;
  execute replace(definition,needle,$hint$  if not found then
    if p_action='claim' and p_device.centre='singapore' and p_device.issued_at<=stamp-interval '60 days' then
      return '{"job":null,"renew":true}'::jsonb;
    end if;
    return denied;
  end if;$hint$);
end;
$migration$;

create function public.eco_renew_dispatcher(p_token_hash text,p_next_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  device eco_private.whatsapp_dispatchers;
  stamp timestamptz;
begin
  if p_token_hash is null or p_next_hash is null or p_token_hash=p_next_hash
    or p_token_hash !~ '^[a-f0-9]{64}$' or p_next_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid dispatcher operation' using errcode='22023';
  end if;
  select d.* into device from eco_private.whatsapp_dispatchers d
    join eco_private.users u on u.id=d.owner_id
    join eco_private.whatsapp_routes r on r.centre=d.centre and r.owner_id=d.owner_id
    where d.centre='singapore' and d.token_hash in (p_token_hash,p_next_hash)
      and r.may_connect and u.is_admin and u.is_spc_trader and u.is_active and u.activated_at is not null
      and u.deleted_at is null and u.access_hold_request is null
    for update of d;
  stamp:=clock_timestamp();
  if not found or device.issued_at<=stamp-interval '90 days' then
    raise exception 'Dispatcher is not connected' using errcode='28000';
  end if;
  -- A lost response can only be reconciled by proving possession of the
  -- replacement. A replay must never extend expiry or signal readiness.
  if device.token_hash=p_next_hash then return '{"renewed":true}'::jsonb; end if;
  if device.issued_at>stamp-interval '60 days' or device.paused
    or device.last_seen_at is null or device.last_seen_at<=stamp-interval '15 seconds'
    or eco_private.dispatch_outage() is distinct from 'ready'
    or exists(select from eco_private.whatsapp_deliveries
      where centre=device.centre and (status='queued' or
        (status in ('claimed','sending') and lease_until>stamp)))
    or exists(select from eco_private.whatsapp_dispatch_checks
      where centre=device.centre and device_issued_at=device.issued_at and finished_at is null
        and ((claimed_at is null and queued_at>=stamp-interval '3 minutes')
          or coalesce(reserved_at,claimed_at)>=stamp-interval '45 seconds')) then
    return '{"renewed":false}'::jsonb;
  end if;
  update eco_private.whatsapp_dispatchers set token_hash=p_next_hash,issued_at=stamp
    where centre=device.centre and token_hash=p_token_hash;
  return '{"renewed":true}'::jsonb;
end;
$$;
revoke all on function public.eco_renew_dispatcher(text,text) from public,anon,authenticated,service_role;
grant execute on function public.eco_renew_dispatcher(text,text) to service_role;
update eco_private.platform_versions set migration_head='20261230030501' where component='whatsapp-dispatch';
