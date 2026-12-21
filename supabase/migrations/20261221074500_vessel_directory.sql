-- Reference identities only. Neither enquiries nor operator-entered corrections are shared.
create table eco_private.vessel_directory (
  vessel text not null check (vessel ~ '^[A-Z0-9][A-Z0-9 .()''-]{2,99}$' and vessel ~ '[A-Z]'),
  imo text not null check (imo ~ '^[1-9][0-9]{6}$'),
  source text not null check (source in ('lookup','eu-mrv')),
  source_url text not null check (length(source_url)<=500 and source_url like 'https://%'),
  edition text,
  checked_at timestamptz not null,
  primary key (vessel,imo,source)
);
alter table eco_private.vessel_directory enable row level security;
revoke all on table eco_private.vessel_directory from public, anon, authenticated, service_role;
create index vessel_directory_by_imo on eco_private.vessel_directory(imo,vessel);

-- Only accept source-backed results of server-completed live requests.
create function eco_private.remember_imo(p_result jsonb,p_checked timestamptz) returns void
language sql set search_path='' as $$
  insert into eco_private.vessel_directory(vessel,imo,source,source_url,checked_at)
  select distinct on (v,i) v,i,'lookup',u,p_checked
  from (
    select upper(regexp_replace(btrim(s->>'vessel'),'\s+',' ','g')) v, s->>'value' i, s->>'sourceUrl' u
    from jsonb_array_elements(case when jsonb_typeof(p_result->'suggestions')='array'
      then p_result->'suggestions' else '[]'::jsonb end) s where s->>'field'='imo'
  ) candidates
  where v ~ '^[A-Z0-9][A-Z0-9 .()''-]{2,99}$' and v ~ '[A-Z]'
    and length(u)<=500 and u ~ '^https://([a-z0-9-]+\.)*(imo\.org|vesselfinder\.com|marinetraffic\.com|equasis\.org|classnk\.or\.jp|krs\.co\.kr)/[^?#[:space:]]+$'
    and case when i ~ '^[1-9][0-9]{6}$' then
      (select sum(substr(i,k,1)::int*(8-k)) from generate_series(1,6) k)%10=right(i,1)::int else false end
  on conflict(vessel,imo,source) do update set checked_at=excluded.checked_at,source_url=excluded.source_url
    where excluded.checked_at>eco_private.vessel_directory.checked_at;
$$;
revoke all on function eco_private.remember_imo(jsonb,timestamptz) from public,anon,authenticated,service_role;

create function eco_private.capture_imo() returns trigger
language plpgsql set search_path='' as $$
begin
  perform eco_private.remember_imo(new.result,new.completed_at);
  return new;
end;$$;
revoke all on function eco_private.capture_imo() from public,anon,authenticated,service_role;
create trigger capture_imo after update of state on eco_private.parser_ai_requests
  for each row when (new.state='complete' and old.state='pending' and new.data_mode='live' and new.completed_at is not null)
  execute function eco_private.capture_imo();

select eco_private.remember_imo(result,completed_at) from eco_private.parser_ai_requests
where data_mode='live' and state='complete' and completed_at>now()-interval '90 days';

-- One indexed read per batch. Suppress ambiguous names and renamed vessels in both directions.
create function public.eco_lookup_vessels(p_names text[]) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform eco_private.current_member();
  if p_names is null or cardinality(p_names) not between 1 and 60 or array_ndims(p_names)<>1
    or exists(select from unnest(p_names) n where n is null or n !~ '^[A-Z0-9][A-Z0-9 .()''-]{2,99}$' or n !~ '[A-Z]') then
    raise exception 'Invalid vessel names' using errcode='22023';
  end if;
  return (
    with fresh as not materialized (
      select * from eco_private.vessel_directory
      where checked_at>now()-case source when 'lookup' then interval '90 days' else interval '180 days' end
        and checked_at<=now()
    ), matches as (
      select distinct on (d.vessel) d.vessel,d.imo,d.source,d.source_url,d.edition
      from fresh d where d.vessel=any(p_names)
        and not exists(select from fresh x where x.vessel=d.vessel and x.imo<>d.imo)
        and not exists(select from fresh x where x.imo=d.imo and x.vessel<>d.vessel)
      order by d.vessel, (d.source='lookup') desc
    )
    select coalesce(jsonb_agg(jsonb_build_object('vessel',vessel,'value',imo,'url',source_url,'edition',edition)),'[]'::jsonb)
    from matches
  );
end;$$;
revoke all on function public.eco_lookup_vessels(text[]) from public,anon,authenticated,service_role;
grant execute on function public.eco_lookup_vessels(text[]) to authenticated;

insert into eco_private.platform_versions(component,migration_head) values('vessel-directory','20261221074500');
