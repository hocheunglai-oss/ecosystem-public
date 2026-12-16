-- Only the result of the quantity comparison leaves the database.
create function eco_private.enquiry_amounts(products jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
  select case when count(*) between 1 and 3 and count(distinct product->>'grade')=count(*)
      and bool_and(bounds is not null and product->>'grade' in ('HSFO','VLSFO','LSMGO'))
    then jsonb_object_agg(product->>'grade',jsonb_build_array(bounds[1]::numeric,coalesce(bounds[2],bounds[1])::numeric))
    end
  from jsonb_array_elements(products) product
  cross join lateral regexp_match(
    translate(product->>'quantityText','–—−,','---'),
    '^\s*([0-9]+(?:\.[0-9]+)?)(?:\s*(?:-|~|to|/)\s*([0-9]+(?:\.[0-9]+)?))?\s*(?:MTS?|metric\s+tonnes?)?\s*$','i') as parsed(bounds);
$$;
revoke all on function eco_private.enquiry_amounts(jsonb) from public,anon,authenticated,service_role;

create function public.eco_enquiry_vessel_history(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor eco_private.users;
  imo text := p_query->>'imo';
  vessel_name text := upper(btrim(p_query->>'vessel'));
  requested jsonb;
  result jsonb;
begin
  actor := eco_private.current_member();
  perform eco_private.inbox_live(p_query);
  if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Preview is read only' using errcode='42501';
  end if;
  perform eco_private.admin_check_keys(p_query,array['dataMode','imo','vessel','products']);
  if jsonb_typeof(p_query->'imo') is distinct from 'string' or imo !~ '^[0-9]{7}$'
    or jsonb_typeof(p_query->'vessel') is distinct from 'string' or octet_length(p_query->>'vessel')>500
    or jsonb_typeof(p_query->'products') is distinct from 'array' or octet_length((p_query->'products')::text)>2048 then
    raise exception 'Invalid vessel lookup' using errcode='22023';
  end if;
  requested := eco_private.enquiry_amounts(p_query->'products');
  -- The same reviewed, permission-filtered fixture register used by Fixtures.
  with stems as materialized (
    select r.fixture_date,r.id,r.item,nullif(btrim(r.item->>'imo'),'') is null as name_only
    from eco_private.fixture_register_with_review(actor) r
    where r.include_in_statistics and r.item->>'cancelled'='false'
      and (btrim(r.item->>'imo')=imo or (
        nullif(btrim(r.item->>'imo'),'') is null and not (r.item ? 'status') and vessel_name<>''
        and upper(btrim(r.item->>'vessel'))=vessel_name))
    order by r.fixture_date desc,r.id desc limit 3
  ), matching as materialized (
    select e.id,e.owner_id,e.owner_name,e.updated_at,e.disposition,e.lost_reason,e.reviewed->'products' as products
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    where e.status='confirmed' and e.port->>'countryCode'='SG' and btrim(e.reviewed->>'imo')=imo
      and e.disposition in ('open','lost')
      and not exists(select 1 from eco_private.fixture_bookings b where b.enquiry_id=e.id)
  ), peers as (
    select distinct m.owner_name,amounts.value=requested as exact
    from matching m cross join lateral (select eco_private.enquiry_amounts(m.products) as value) amounts
    where m.owner_id<>actor.id and m.disposition='open' and requested is not null and amounts.value is not null
  ), losses as (
    select m.updated_at,m.lost_reason from matching m where m.disposition='lost'
    order by m.updated_at desc,m.id desc limit 3
  )
  select jsonb_build_object(
    'peers',coalesce((select jsonb_agg(jsonb_build_object('trader',owner_name,'exact',exact)
      order by exact desc,owner_name) from peers),'[]'),
    'stems',coalesce((select jsonb_agg(jsonb_build_object('date',r.fixture_date,'nameOnly',r.name_only,
      'suppliers',array(
        select s.short_name from eco_private.fixture_supply_lines l
          join eco_private.suppliers s on s.id=l.supplier_id where l.fixture_id=r.id
        union
        select line->>'supplier' from jsonb_array_elements(coalesce(r.item->'supplyRows',jsonb_build_array(r.item))) line
          where nullif(line->>'supplier','') is not null
            and (line->>'cancelled' is distinct from 'true' or r.item->>'sourceReinstated'='true')
        order by 1
      )) order by r.fixture_date desc,r.id desc) from stems r),'[]'),
    'losses',coalesce((select jsonb_agg(jsonb_build_object('date',(updated_at at time zone 'Asia/Hong_Kong')::date,
      'reason',lost_reason) order by updated_at desc) from losses),'[]')
  ) into result;
  return result;
end;
$$;
revoke all on function public.eco_enquiry_vessel_history(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_enquiry_vessel_history(jsonb) to authenticated;
update eco_private.platform_versions set migration_head='20261216104500' where component='commercial-enquiries';
