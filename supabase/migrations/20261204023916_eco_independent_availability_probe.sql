-- Record results outside the web host when the operator enables the ECO cron probe.
-- SQL tests and other environments never schedule network traffic from a migration.
create table eco_private.external_availability_probe (
  singleton boolean primary key default true check(singleton),
  requested_at timestamptz,
  home_request bigint,
  session_request bigint,
  observed_at timestamptz,
  check_run bigint,
  status text check(status in ('healthy','degraded','unavailable'))
);
insert into eco_private.external_availability_probe default values;
alter table eco_private.external_availability_probe enable row level security;
revoke all on eco_private.external_availability_probe from public,anon,authenticated,service_role;

create function eco_private.check_eco_availability() returns void
language plpgsql set search_path='' as $$
declare
  probe eco_private.external_availability_probe;
  home_ok boolean;
  session_ok boolean;
  response_count integer;
begin
  select * into probe from eco_private.external_availability_probe where singleton for update;
  if probe.requested_at is not null then
    select count(*),
      bool_or(status_code=200 and strpos(content,'id="root"')>0 and not coalesce(timed_out,false)) filter(where id=probe.home_request),
      bool_or(status_code=401 and strpos(content,'"user":null')>0 and not coalesce(timed_out,false)) filter(where id=probe.session_request)
      into response_count,home_ok,session_ok
      from net._http_response where id in (probe.home_request,probe.session_request);
    if response_count=2 then
      update eco_private.external_availability_probe set observed_at=probe.requested_at,check_run=probe.home_request,
        status=case when home_ok and session_ok then 'healthy'
          when coalesce(home_ok,false) or coalesce(session_ok,false) then 'degraded' else 'unavailable' end
        where singleton;
    elsif probe.requested_at>statement_timestamp()-interval '10 minutes' then
      return;
    end if;
  end if;
  update eco_private.external_availability_probe set requested_at=clock_timestamp(),
    home_request=net.http_get('https://eco.fcuno.com/',timeout_milliseconds:=8000),
    session_request=net.http_get('https://eco.fcuno.com/api/access/session',timeout_milliseconds:=8000)
    where singleton;
end;
$$;

update eco_private.platform_versions set migration_head='20261204023916' where component='administration';
revoke all on function eco_private.check_eco_availability() from public,anon,authenticated,service_role;

alter table eco_private.operational_evidence drop constraint operational_evidence_source_check,
  drop constraint operational_evidence_kind_check,
  add check((kind='external-availability' and source='github-actions')
    or (kind='restore-test' and source='local-restore' and status='healthy'));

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
    ) evidence
  ),'[]'::jsonb));
end;
$$;
