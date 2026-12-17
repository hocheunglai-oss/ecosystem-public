-- Only the authenticated worker adapter writes these observations. A missing report expires.
create table eco_private.watchdog_status (
 singleton boolean primary key default true check(singleton),
 observed_at timestamptz not null,
 availability text not null check(availability in ('healthy','degraded','unavailable')),
 mail text not null check(mail in ('ready','accepted','unavailable'))
);
alter table eco_private.watchdog_status enable row level security;
revoke all on eco_private.watchdog_status from public,anon,authenticated,service_role;

create function public.eco_report_watchdog(p_availability text,p_mail text) returns void
language sql security definer set search_path='' as $$
 insert into eco_private.watchdog_status(observed_at,availability,mail) values(statement_timestamp(),p_availability,p_mail)
 on conflict(singleton) do update set observed_at=excluded.observed_at,availability=excluded.availability,mail=excluded.mail
 where eco_private.watchdog_status.observed_at<=excluded.observed_at;
$$;
revoke all on function public.eco_report_watchdog(text,text) from public,anon,authenticated;
grant execute on function public.eco_report_watchdog(text,text) to service_role;

create or replace function eco_private.admin_evidence() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform eco_private.admin_read_member();
  return jsonb_build_object('items',coalesce((
    select jsonb_agg(jsonb_build_object('checkRun',check_run,'observedAt',observed_at,'status',status,
      'latencyMs',latency_ms,'source',source,'kind',kind) order by observed_at desc)
    from (
      (select check_run,observed_at,status,latency_ms,source,kind from eco_private.operational_evidence
        where kind='external-availability' order by observed_at desc limit 20)
      union all
      (select check_run,observed_at,status,latency_ms,source,kind from eco_private.operational_evidence
        where kind='restore-test' order by observed_at desc limit 1)
      union all
      select check_run::text,observed_at,status,null::integer,'supabase-cron','external-availability'
        from eco_private.external_availability_probe where singleton and observed_at is not null
      union all
      select floor(extract(epoch from observed_at))::bigint::text,observed_at,availability,null::integer,'fcuno-watchdog','external-availability'
        from eco_private.watchdog_status
      union all
      select floor(extract(epoch from observed_at))::bigint::text,observed_at,
        case when mail='unavailable' then 'unavailable' else 'healthy' end,null::integer,'watchdog-'||mail,'error-alerting'
        from eco_private.watchdog_status
    ) evidence
  ),'[]'::jsonb));
end;
$$;

-- Only resolve labels for known object types. Preserve immutable IDs and the recorded events.
create or replace function eco_private.list_audit(p_query jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare records jsonb; n integer; cursor_time timestamptz; cursor_id text;
begin
 perform eco_private.admin_read_member(); perform eco_private.admin_validate_query(p_query,array[]::text[]); n:=(p_query->>'limit')::integer;
 if p_query->>'cursor'<>'' then cursor_time:=split_part(p_query->>'cursor','|',1)::timestamptz; cursor_id:=split_part(p_query->>'cursor','|',2); if cursor_id !~ '^(access|administration):[0-9]+$' then raise exception 'Invalid cursor' using errcode='22023'; end if; end if;
 with events as (
 select 'access:'||a.id as id,a.occurred_at,a.actor_id,coalesce(u.display_name,'SYSTEM') as actor_name,a.target_id,a.action,'access'::text as source,eco_private.audit_access_details(a.before_access,a.after_access) as details,t.display_name as target_name from eco_private.access_audit a left join eco_private.users u on u.id=a.actor_id left join eco_private.users t on t.id=a.target_id
 union all
 select 'administration:'||a.id,a.occurred_at,a.actor_id,a.actor_name,a.target_id,a.action,'administration',a.details,
   coalesce(f.title,t.display_name,b.vessel_override,e.reviewed->>'vessel',h.vessel)
 from eco_private.administration_events a
 left join eco_private.feedback f on a.action like 'feedback-%' and f.id=a.target_id and f.category<>'profile-change'
 left join eco_private.profile_requests r on a.action like 'profile-change-%' and r.id=a.target_id
 left join eco_private.users t on t.id=r.user_id
 left join eco_private.fixture_bookings b on a.action like 'fixture-%' and b.id=a.target_id
 left join eco_private.commercial_enquiries e on e.id=case when a.action like 'commercial-enquiry-%' then a.target_id else b.enquiry_id end
 left join lateral (select fh.vessel from eco_private.fixture_history fh
    where a.action like 'fixture-%' and (fh.id=a.target_id or fh.booking_group_id=a.target_id)
    order by fh.id limit 1) h on true
 ), selected as (
 select * from events where (cursor_time is null or (occurred_at,id)<(cursor_time,cursor_id))
 and (p_query->>'search'='' or action ilike '%'||(p_query->>'search')||'%' or target_name ilike '%'||(p_query->>'search')||'%' or actor_name ilike '%'||(p_query->>'search')||'%' or coalesce(target_id::text,'') ilike '%'||(p_query->>'search')||'%')
 order by occurred_at desc,id desc limit n+1
 )
 select coalesce(jsonb_agg(jsonb_build_object('data',jsonb_build_object('id',id,'occurredAt',occurred_at,'actorId',actor_id,'actorName',actor_name,'targetId',target_id,'targetName',target_name,'action',action,'source',source,'details',details),'cursor',occurred_at::text||'|'||id) order by occurred_at desc,id desc),'[]'::jsonb) into records from selected;
 return eco_private.admin_page(records,n);
end;$$;

update eco_private.platform_versions set migration_head='20261217113200' where component='administration';
