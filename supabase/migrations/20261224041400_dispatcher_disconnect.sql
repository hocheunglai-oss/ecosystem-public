-- Use the existing authenticated device lock. A stale device cannot remove
-- its replacement. Retain the group assignments and all delivery history.
do $migration$
declare
  definition text:=pg_get_functiondef('public.eco_whatsapp_dispatch(text,text,uuid,uuid)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ($a$'pause','heartbeat','claim','reserve'$a$,
     $b$'disconnect','pause','heartbeat','claim','reserve'$b$),
    ($a$if p_action='pause' then$a$,
     $b$if p_action='disconnect' then
    if exists(select from eco_private.whatsapp_deliveries
      where centre=device.centre and (status='queued' or
        (status in ('claimed','sending') and lease_until>stamp)))
    or exists(select from eco_private.whatsapp_dispatch_checks
      where centre=device.centre and device_issued_at=device.issued_at and finished_at is null
        and ((claimed_at is null and queued_at>=stamp-interval '3 minutes')
          or coalesce(reserved_at,claimed_at)>=stamp-interval '45 seconds')) then
      return '{"accepted":false}'::jsonb;
    end if;
    delete from eco_private.whatsapp_dispatchers where centre=device.centre and token_hash=p_token_hash;
    insert into eco_private.administration_events(actor_id,actor_name,action,details)
      select id,display_name,'whatsapp-dispatcher-disconnected',jsonb_build_object('centre',device.centre)
        from eco_private.users where id=device.owner_id;
    return '{"accepted":true}'::jsonb;
  end if;
  if p_action='pause' then$b$)
  ) as changes(original,replacement)
  loop
    if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
      raise exception 'Unexpected dispatcher definition';
    end if;
    definition:=replace(definition,patch.original,patch.replacement);
  end loop;
  execute definition;
end;$migration$;

update eco_private.platform_versions set migration_head='20261224041400' where component='whatsapp-dispatch';
