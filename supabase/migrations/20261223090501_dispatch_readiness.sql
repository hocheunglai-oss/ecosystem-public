-- Settings must agree with the delivery gate, including pauses and active leases.
create or replace function public.eco_whatsapp_route() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare member eco_private.users:=eco_private.current_member();
begin
  return jsonb_build_object('routes',coalesce((
    select jsonb_agg(jsonb_build_object('centre',r.centre,'groupName',r.group_name,'enabled',r.enabled_at is not null,
      'canConnect',r.may_connect and member.is_admin and member.is_spc_trader,
      'connected',d.centre is not null and r.centre='singapore' and eco_private.dispatch_outage()='ready',
      'paired',d.centre is not null and d.issued_at>statement_timestamp()-interval '90 days',
      'paused',coalesce(d.paused,false) and d.issued_at>statement_timestamp()-interval '90 days') order by r.centre)
    from eco_private.whatsapp_routes r left join eco_private.whatsapp_dispatchers d on d.centre=r.centre and d.owner_id=r.owner_id
    where r.owner_id=member.id
  ),'[]'::jsonb));
end;
$$;

-- Preserve the single-device lock. A paused device cannot look like an idle poll.
do $migration$
declare patch record; definition text;
begin
 for patch in select * from (values
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$if device.paused and p_action='claim' then return '{"job":null}'::jsonb;$a$,
  $b$if device.paused and p_action='claim' then return '{"job":null,"paused":true}'::jsonb;$b$),
 ('public.eco_connect_whatsapp_dispatcher(text)',
  $a$issued_at=excluded.issued_at,last_seen_at=null;$a$,
  $b$issued_at=excluded.issued_at,last_seen_at=null,paused=false;$b$)
 ) as changes(signature,original,replacement)
 loop
  definition:=pg_get_functiondef(patch.signature::regprocedure);
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected dispatcher definition for %',patch.signature;
  end if;
  execute replace(definition,patch.original,patch.replacement);
 end loop;
end;$migration$;
update eco_private.platform_versions set migration_head='20261223090501' where component='whatsapp-dispatch';
