-- Use exactly the same eligible lines and calendar as SPC. One response, no peer details.
create function eco_private.supplier_statistics(member eco_private.users, port jsonb, p_supplier_id uuid, as_of date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  this_year integer := extract(year from as_of);
begin
  if port is null or not exists (
    select 1 from eco_private.suppliers s where s.id=p_supplier_id and s.archived_at is null
      and s.country_code=port->>'countryCode'
      and lower(trim(s.record->>'portName'))=lower(port->>'portName')
  ) then raise exception 'Invalid supplier or port' using errcode='22023'; end if;

  return (
    with lines as materialized (
      select supplier_id,booking_id,fixture_date,quantity,estimated,cancelled
      from eco_private.port_report_lines(member,port,make_date(this_year-1,1,1),as_of)
    ), recent as (
      select supplier_id,count(distinct booking_id) as stems,coalesce(sum(quantity),0) as volume
      from lines where not cancelled and fixture_date>=as_of-89 group by supplier_id
    ), ranked as (
      select *,rank() over(order by stems desc) as stem_rank,
        rank() over(order by volume desc) as volume_rank,count(*) over() as peers from recent
    ), months as (
      select extract(month from fixture_date) as m,
        count(distinct booking_id) filter(where extract(year from fixture_date)=this_year) as stems,
        count(distinct booking_id) filter(where extract(year from fixture_date)=this_year-1) as prior_stems,
        sum(quantity) filter(where extract(year from fixture_date)=this_year) as volume,
        sum(quantity) filter(where extract(year from fixture_date)=this_year-1) as prior_volume
      from lines where supplier_id=p_supplier_id and not cancelled group by 1
    ), series as (
      select jsonb_agg(jsonb_build_object('month',n,'current',coalesce(volume,0),'previous',coalesce(prior_volume,0)) order by n) as monthly,
        jsonb_agg(jsonb_build_object('month',n,'current',coalesce(stems,0),'previous',coalesce(prior_stems,0)) order by n) as stems
      from generate_series(1,12) n left join months on m=n
    )
    select jsonb_build_object('year',this_year,'through',as_of,'monthly',s.monthly,'stems',s.stems,
      'totalStems',coalesce(r.stems,0),'totalVolume',coalesce(r.volume,0),
      'stemRank',r.stem_rank,'volumeRank',case when r.volume>0 then r.volume_rank end,
      'suppliers',coalesce(r.peers,(select count(*) from recent)),
      'estimated',exists(select 1 from lines where supplier_id=p_supplier_id and estimated and not cancelled and quantity is not null),
      'cancelled',(select count(distinct booking_id) from lines where supplier_id=p_supplier_id and cancelled and fixture_date>=as_of-89))
    from series s left join ranked r on r.supplier_id=p_supplier_id
  );
end;
$$;
revoke all on function eco_private.supplier_statistics(eco_private.users,jsonb,uuid,date) from public,anon,authenticated,service_role;

create function public.eco_supplier_statistics(p_port_id text, p_supplier_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select eco_private.supplier_statistics(eco_private.current_member(),eco_private.supplier_port(p_port_id),
    p_supplier_id,(statement_timestamp() at time zone 'Asia/Singapore')::date);
$$;
revoke all on function public.eco_supplier_statistics(text,uuid) from public,anon,service_role;
grant execute on function public.eco_supplier_statistics(text,uuid) to authenticated;

-- Guard direct writes as well as API edits. Leave prior imports and history intact.
create function eco_private.check_supplier_contacts_grades()
returns trigger language plpgsql set search_path='' as $$
declare
  grades text[] := regexp_split_to_array(upper(trim(new.record#>>'{info,availableGrade}')), '[[:space:]]*[,/·][[:space:]]*');
  info jsonb := new.record->'info';
begin
  if tg_op='INSERT' or old.record->'contacts' is distinct from new.record->'contacts' then
    if exists (select 1 from jsonb_array_elements(new.record->'contacts') c
      where c->>'phone'<>'' and c->>'phone' !~ '^[+][1-9][0-9]{6,14}$')
    then raise exception 'Invalid international phone number' using errcode='22023'; end if;
  end if;
  if tg_op='INSERT' or old.record->'info' is distinct from info then
    if (trim(info->>'foBdn')<>'' and not coalesce(grades && array['HSFO','VLSFO'],false))
      or (trim(info->>'goBdn')<>'' and not coalesce('LSMGO'=any(grades),false))
    then raise exception 'BDN requires a matching grade' using errcode='22023'; end if;
  end if;
  return new;
end;
$$;
revoke all on function eco_private.check_supplier_contacts_grades() from public,anon,authenticated,service_role;
create trigger supplier_contacts_grades before insert or update of record on eco_private.suppliers
for each row execute function eco_private.check_supplier_contacts_grades();
insert into eco_private.platform_versions(component,migration_head) values('supplier-statistics','20261228084503');
