-- Read paths only. Existing RPC signatures, grants and owner boundaries are retained.
create index eco_board_ongoing_order on eco_private.commercial_enquiries(updated_at desc,id desc)
  where status='confirmed' and disposition='open' and port->>'countryCode'='SG';
create index eco_board_recent_order on eco_private.commercial_enquiries(updated_at desc,id desc)
  where status='confirmed' and port->>'countryCode'='SG';
create index eco_confirmed_loss_order on eco_private.commercial_enquiries(created_at desc,id desc)
  where status='confirmed' and disposition='lost';

CREATE OR REPLACE FUNCTION public.eco_get_commercial_enquiries(p_query jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
as $$
declare actor eco_private.users;row eco_private.commercial_enquiries;eid uuid;inbox uuid;n integer:=25;scope text;ct timestamptz;cid uuid;c text;items jsonb;next_cursor text;
 search_term text; requested_ids uuid[];
begin
 actor:=eco_private.current_member();perform eco_private.inbox_live(p_query);
 if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then raise exception 'Preview is read only' using errcode='42501';end if;
 perform eco_private.admin_check_keys(p_query,array['dataMode','id','inboxId','scope','limit','cursor','search','ids']);
 if p_query ? 'id' or p_query ? 'inboxId' then
  if (select count(*) from jsonb_object_keys(p_query))<>2 then raise exception 'Invalid enquiry query' using errcode='22023';end if;
  if p_query ? 'id' then
   eid:=eco_private.inbox_uuid(p_query,'id');select * into row from eco_private.commercial_enquiries where id=eid and owner_id=actor.id;
   if not found then raise exception 'Record not found' using errcode='PT404';end if;
  else
   inbox:=eco_private.inbox_uuid(p_query,'inboxId');
   if not exists(select 1 from eco_private.inbox_messages where id=inbox and owner_id=actor.id and status='accepted') then raise exception 'Record not found' using errcode='PT404';end if;
   select * into row from eco_private.commercial_enquiries where inbox_id=inbox and owner_id=actor.id;
   if not found then return jsonb_build_object('item',null);end if;
  end if;
  return jsonb_build_object('item',eco_private.commercial_detail(row));
 end if;
 scope:=coalesce(p_query->>'scope','mine');
 if scope not in ('mine','singapore','workbench','lost','lost-records') then raise exception 'Invalid scope' using errcode='22023';end if;
 if scope='singapore' and not(actor.is_admin or actor.is_spc_trader) then raise exception 'Forbidden' using errcode='42501';end if;
 if p_query ? 'limit' then
  if jsonb_typeof(p_query->'limit') is distinct from 'number' or p_query->>'limit' !~ '^[1-9][0-9]?$' then raise exception 'Invalid limit' using errcode='22023';end if;
  n:=(p_query->>'limit')::integer;if n>50 then raise exception 'Invalid limit' using errcode='22023';end if;
 end if;
 -- Never let a report search inspect raw messages, buyer fields or private remarks.
 if p_query ? 'search' then
  if scope<>'lost-records' or jsonb_typeof(p_query->'search')<>'string' or length(p_query->>'search')>160 then
   raise exception 'Invalid search' using errcode='22023';
  end if;
  search_term:=nullif(lower(trim(p_query->>'search')),'');
 end if;
 if p_query ? 'ids' then
  if scope<>'workbench' or p_query ? 'cursor' or jsonb_typeof(p_query->'ids')<>'array'
    or jsonb_array_length(p_query->'ids') not between 1 and n then
   raise exception 'Invalid enquiry IDs' using errcode='22023';
  end if;
  requested_ids:=array(select value::uuid from jsonb_array_elements_text(p_query->'ids'));
 end if;
 if p_query ? 'cursor' then
  c:=eco_private.inbox_text(p_query,'cursor',1,100);
  if c !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9:.+Z-]+\|[0-9a-f-]{36}$' then raise exception 'Invalid cursor' using errcode='22023';end if;
  begin ct:=split_part(c,'|',1)::timestamptz;cid:=split_part(c,'|',2)::uuid;exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then raise exception 'Invalid cursor' using errcode='22023';end;
  if not isfinite(ct) then raise exception 'Invalid cursor' using errcode='22023';end if;
 end if;
 with candidates as materialized (
  select r.* from eco_private.commercial_enquiries r where
   case when scope='lost-records' then r.status='confirmed' and r.disposition='lost'
     and (search_term is null or strpos(lower(concat_ws(' ',r.reviewed->>'vessel',r.reviewed->>'imo',
       r.owner_name,r.port->>'portName',r.lost_reason)),search_term)>0)
     else r.owner_id=actor.id and ((scope='lost' and r.disposition='lost')
       or (scope<>'lost' and r.disposition in ('open','postponed'))) end
   and (scope<>'singapore' or exists(
     select 1 from eco_private.commercial_enquiry_queue q where q.enquiry_id=r.id
   ))
   and (scope <> 'workbench' or not exists (
     select 1 from eco_private.fixture_bookings f where f.enquiry_id=r.id
   ))
   and (requested_ids is null or r.id=any(requested_ids))
   and (ct is null or (r.created_at,r.id)<(ct,cid)) order by r.created_at desc,r.id desc limit n+1
 ), page as (select * from candidates order by created_at desc,id desc limit n)
 select (select coalesce(jsonb_agg(case when scope='lost-records' then jsonb_build_object(
    'id',p.id,'reference','ECO-'||lpad(p.reference_number::text,greatest(8,length(p.reference_number::text)),'0'),
    'revision',p.revision,'status',p.status,'outcome',p.disposition,'ownerId',p.owner_id,'ownerName',p.owner_name,
    'vessel',p.reviewed->'vessel','imo',p.reviewed->'imo','eta',p.reviewed->'eta','products',coalesce((
      select jsonb_agg(jsonb_build_object('grade',line->>'grade','quantityText',line->>'quantityText') order by lines.n)
      from jsonb_array_elements(p.reviewed->'products') with ordinality as lines(line,n)),'[]'::jsonb),
    'port',case when p.port is not null then jsonb_build_object('id',p.port->>'id','countryCode',p.port->>'countryCode',
      'countryName',p.port->>'countryName','portName',p.port->>'portName') end,'lostReason',p.lost_reason,'queue',null,'createdAt',p.created_at,'confirmedAt',p.confirmed_at,'updatedAt',p.updated_at)
    else eco_private.commercial_summary(p) end order by p.created_at desc,p.id desc),'[]'::jsonb) from page p),
  case when (select count(*) from candidates)>n then (select created_at::text||'|'||id::text from page order by created_at,id limit 1) end into items,next_cursor;
 return jsonb_build_object('items',items,'nextCursor',next_cursor);
end;
$$;

CREATE OR REPLACE FUNCTION public.eco_read_supplier_board(p_token text DEFAULT NULL::text, p_ids uuid[] DEFAULT NULL::uuid[], p_reply uuid DEFAULT NULL::uuid, p_revision integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
as $$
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
  -- Bound only the completed section. An unbounded set of open keys is
  -- synchronised with 50-row detail requests, including bulk email members.
  with eligible as not materialized (
    select e.id,e.revision,e.updated_at,e.confirmed_at,e.owner_id,e.owner_name,e.disposition,
      e.inbox_id,(e.disposition='open' and f.id is null) as ongoing
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    left join eco_private.fixture_bookings f on f.enquiry_id=e.id
    where e.status='confirmed' and e.port->>'countryCode'='SG' and f.deleted_at is null
  ), recent as (
    select ranked.*,m.email_batch,m.batch_position
    from (
      select * from eligible where ongoing
      union all
      (select * from eligible where not ongoing order by updated_at desc,id desc limit 250)
    ) ranked
    left join eco_private.inbox_messages m on m.id=ranked.inbox_id and m.owner_id=ranked.owner_id
  ), board as materialized (
    select e.*,d.status delivery,
      case when e.disposition<>'open' then e.disposition when f.cancelled_at is not null then 'cancelled'
        when f.id is not null then 'stem' else 'open' end trade_status,
      (e.disposition='open' and f.id is null and r.owner_id is not null and (d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name))) can_reply
    from recent e left join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
    left join eco_private.fixture_bookings f on f.enquiry_id=e.id
    left join eco_private.whatsapp_routes r on r.centre='singapore' and r.owner_id=e.owner_id
  ), keyed as materialized (
    select b.*,md5(concat_ws('|',revision,delivery,trade_status,can_reply,owner_name,email_batch,batch_position)) k from board b
  ), summary as (
    select md5(coalesce(string_agg(id::text||k,',' order by ongoing desc,updated_at desc,id desc),'')) token from keyed
  )
  select case
    when p_ids is null and s.token=p_token then jsonb_build_object('token',s.token)
    when p_ids is null and p_token is not null then jsonb_build_object('token',s.token,'index',coalesce((
      select jsonb_agg(jsonb_build_array(id,k) order by ongoing desc,updated_at desc,id desc) from keyed),'[]'))
    else jsonb_build_object('token',s.token,'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'key',b.k,'batchId',b.email_batch,'batchPosition',b.batch_position,'revision',b.revision,'buyerTrader',b.owner_name,
        'updatedAt',b.updated_at,'createdAt',b.confirmed_at,'delivery',b.delivery,'status',b.trade_status,'canReply',b.can_reply,
        'event',coalesce(h.action,'created'),'eventRevision',coalesce(h.revision,0),'message',eco_private.board_message(e.reviewed),
        'previous',eco_private.board_message(h.details->'previousReview')) order by b.ongoing desc,b.updated_at desc,b.id desc)
      from (select * from keyed where p_ids is null or id=any(p_ids)
            order by ongoing desc,updated_at desc,id desc limit 250) b
      join eco_private.commercial_enquiries e on e.id=b.id
      left join lateral (select action,revision,details from eco_private.commercial_enquiry_history
        where enquiry_id=b.id and action in ('amend','reoffer') order by revision desc limit 1) h on true
      ),'[]')) end into result from summary s;
  return result;
end;
$$;

-- Give port reports an import-only path through the existing override, hold,
-- grouping and cancellation rules. Keep all existing register callers unchanged.
do $migration$
declare
  rows_sql text := pg_get_functiondef('eco_private.fixture_register_rows(eco_private.users,uuid,boolean)'::regprocedure);
  review_sql text := pg_get_functiondef('eco_private.fixture_register_with_review(eco_private.users,boolean)'::regprocedure);
begin
  if strpos(rows_sql,'p_id uuid, company_report boolean)')=0 or strpos(rows_sql,'where (p_id is null or b.id=p_id)')=0
    or strpos(review_sql,'p_actor eco_private.users, company_report boolean)')=0
    or strpos(review_sql,'fixture_register_rows(p_actor,null,company_report)')=0 then
    raise exception 'Unexpected register definition';
  end if;
  rows_sql := replace(rows_sql,'p_id uuid, company_report boolean)','p_id uuid, company_report boolean, imports_only boolean)');
  execute replace(rows_sql,'where (p_id is null or b.id=p_id)','where not imports_only and (p_id is null or b.id=p_id)');
  review_sql := replace(review_sql,'p_actor eco_private.users, company_report boolean)',
    'p_actor eco_private.users, company_report boolean, imports_only boolean)');
  execute replace(review_sql,'fixture_register_rows(p_actor,null,company_report)',
    'fixture_register_rows(p_actor,null,company_report,imports_only)');
end;
$migration$;
revoke all on function eco_private.fixture_register_rows(eco_private.users,uuid,boolean,boolean),
  eco_private.fixture_register_with_review(eco_private.users,boolean,boolean) from public,anon,authenticated,service_role;

create or replace function eco_private.fixture_register_rows(member eco_private.users,p_id uuid,company_report boolean)
returns table(id uuid,fixture_date date,pending boolean,search_text text,supplier_id uuid,buyer_id uuid,item jsonb,source_item jsonb)
language sql stable set search_path='' as $$
  select * from eco_private.fixture_register_rows(member,p_id,company_report,false);
$$;
create or replace function eco_private.fixture_register_with_review(p_actor eco_private.users,company_report boolean)
returns table(id uuid,fixture_date date,pending boolean,search_text text,supplier_id uuid,buyer_id uuid,
  item jsonb,missing_buy_price boolean,include_in_statistics boolean)
language sql stable set search_path='' as $$
  select * from eco_private.fixture_register_with_review(p_actor,company_report,false);
$$;

-- Company reports can use confirmed live lines directly. Carry the original
-- unit-bearing price through the import pass instead of re-reading each booking.
create function eco_private.port_report_lines(member eco_private.users, port jsonb, first_day date, last_day date)
returns table(booking_id uuid, fixture_date date, vessel text, buyer_office text, supplier_trader text,
  supplier_id uuid, supplier text, grade text, quantity_text text, quantity numeric,
  estimated boolean, price numeric, cancelled boolean, enquiry_id uuid, line_position bigint, recorded_price text)
language sql stable set search_path='' as $$
  with bookings as materialized (
    select r.id,r.fixture_date,r.item,coalesce((r.item->>'cancelled')::boolean,false) as cancelled
    from eco_private.fixture_register_with_review(member,true,true) r
    where r.include_in_statistics and (first_day is null or r.fixture_date>=first_day)
      and (last_day is null or r.fixture_date<=last_day)
  ), imports as (
    select b.*,s.id as supplier_id,s.short_name,upper(fuel.grade) as grade,
      r.value->>fuel.grade as quantity_text,r.value->>'price' as price,
      (r.ordinality-1)*3+fuel.ordinality as line_position
    from bookings b
    cross join lateral jsonb_array_elements(coalesce(b.item->'supplyRows',jsonb_build_array(b.item))) with ordinality r(value,ordinality)
    cross join unnest(array['hsfo','vlsfo','lsmgo']) with ordinality fuel(grade,ordinality)
    join eco_private.suppliers s on s.id::text=r.value->>'supplierId'
      and s.country_code=port->>'countryCode' and lower(trim(s.record->>'portName'))=lower(port->>'portName')
    where r.value->>fuel.grade is not null
      and (b.cancelled or coalesce((b.item->>'sourceReinstated')::boolean,false)
        or (r.value->>'cancelled')::boolean is not true)
  )
  select l.id,l.fixture_date,l.item->>'vessel',coalesce(nullif(l.item->>'buyerOffice',''),'—'),
    l.item->>'supplierTrader',l.supplier_id,l.short_name,l.grade,l.quantity_text,
    (m.parts[1]::numeric+coalesce(m.parts[2],m.parts[1])::numeric)/2,
    m.parts[2] is not null,
    case when translate(l.price,',$ ','') ~ '^[0-9]{1,8}([.][0-9]{1,6})?$'
      then translate(l.price,',$ ','')::numeric end,
    l.cancelled,null::uuid,l.line_position,
    case when trim(l.price) ~* '^[$]?[0-9,]+([.][0-9]{1,6})?[[:space:]]*/[[:space:]]*(mt|l|liter|litre)$'
      then l.price end
  from imports l
  cross join lateral (select regexp_match(trim(replace(l.quantity_text,',','')),
    '^([0-9]{1,8}(?:[.][0-9]{1,6})?)(?:[[:space:]]*[-–—~][[:space:]]*([0-9]{1,8}(?:[.][0-9]{1,6})?))?$') as parts) m
  union all
  select b.id,b.fixture_date,coalesce(b.vessel_override,e.reviewed->>'vessel'),
    coalesce(nullif(b.buyer_office,''),'—'),st.display_name,s.id,s.short_name,
    l.grade,l.quantity::text,l.quantity,false,l.buy_price,b.cancelled_at is not null,
    b.enquiry_id,(l.line_number*3)::bigint,null::text
  from eco_private.fixture_bookings b
  join eco_private.commercial_enquiries e on e.id=b.enquiry_id and e.port->>'id'=port->>'id'
  join eco_private.users st on st.id=b.supplier_trader_id
  join eco_private.fixture_supply_lines l on l.fixture_id=b.id
  join eco_private.suppliers s on s.id=l.supplier_id
  where b.confirmed_at is not null and b.deleted_at is null
    and (first_day is null or b.fixture_date>=first_day)
    and (last_day is null or b.fixture_date<=last_day);
$$;
revoke all on function eco_private.port_report_lines(eco_private.users,jsonb,date,date) from public,anon,authenticated,service_role;

create or replace function eco_private.port_fixture_lines(member eco_private.users, port jsonb, first_day date, last_day date)
returns table(booking_id uuid, fixture_date date, vessel text, buyer_office text, supplier_trader text,
  supplier_id uuid, supplier text, grade text, quantity_text text, quantity numeric,
  estimated boolean, price numeric, cancelled boolean, enquiry_id uuid, line_position bigint)
language sql stable set search_path='' as $$
  select r.booking_id,r.fixture_date,r.vessel,r.buyer_office,r.supplier_trader,r.supplier_id,r.supplier,
    r.grade,r.quantity_text,r.quantity,r.estimated,r.price,r.cancelled,r.enquiry_id,r.line_position
  from eco_private.port_report_lines(member,port,first_day,last_day) r;
$$;

CREATE OR REPLACE FUNCTION public.eco_read_port_fixtures(p_mode text, p_port_id text, p_search text, p_page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
as $$
declare
  member eco_private.users;
  port jsonb;
  as_of date := (statement_timestamp() at time zone 'Asia/Singapore')::date;
begin
  member:=eco_private.current_member();
  if exists(select 1 from eco_private.role_previews where user_id=member.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Shared fixture reports are unavailable in preview' using errcode='42501';
  end if;
  port:=eco_private.supplier_port(p_port_id);
  if port is null or p_mode is null or p_mode not in ('prices','ranking','statistics')
    or p_search is null or length(p_search)>160 or p_page is null or p_page not between 0 and 9999
    or (p_mode<>'prices' and (p_search<>'' or p_page<>0))
    or (p_mode='statistics' and p_port_id<>'port-singapore') then
    raise exception 'Invalid port fixture report' using errcode='22023';
  end if;
  if p_mode='statistics' then
    if not (member.is_admin or member.is_spc_trader) then raise exception 'Access denied' using errcode='42501'; end if;
    return eco_private.spc_port_statistics(member,port,as_of);
  end if;
  if p_mode='ranking' then
    return (
      with directory as (
        select s.id,s.short_name from eco_private.suppliers s
        where s.country_code=port->>'countryCode' and lower(trim(s.record->>'portName'))=lower(port->>'portName')
          and s.archived_at is null and s.closed_at is null
      ), ranked as (
        select d.id,d.short_name as name,array_agg(distinct l.grade order by l.grade) as grades,
          count(distinct l.booking_id) as fixtures
        from eco_private.port_fixture_lines(member,port,(as_of-interval '12 months')::date+1,as_of) l
        join directory d on d.id=l.supplier_id where not l.cancelled group by 1,2
        order by fixtures desc,name,d.id limit 10
      )
      select jsonb_build_object(
        'items',coalesce((select jsonb_agg(to_jsonb(r) order by r.fixtures desc,r.name,r.id) from ranked r),'[]'::jsonb),
        'supplierCount',(select count(*) from directory),'through',as_of,
        'personal',false)
    );
  end if;
  return (
    with matching as materialized (
      select l.booking_id,l.fixture_date,l.line_position,l.vessel,l.supplier,l.grade,l.quantity_text,l.price,l.recorded_price
      from eco_private.port_report_lines(member,port,null,null) l
      where not l.cancelled and (l.price>0 or l.recorded_price is not null)
        and (trim(p_search)='' or not exists (
          select 1 from regexp_split_to_table(lower(trim(p_search)),'[[:space:]]+') q(word)
          where strpos(lower(concat_ws(' ',l.vessel,l.supplier,l.grade,l.quantity_text,l.price,l.recorded_price,l.fixture_date,
            to_char(l.fixture_date,'FMDD Mon YYYY'))),q.word)=0
        ))
    ), page as (
      select * from matching order by fixture_date desc,booking_id desc,line_position limit 50 offset p_page*50
    )
    select jsonb_build_object('total',(select count(*) from matching),'pageSize',50,'items',
      coalesce(jsonb_agg(jsonb_build_object('id',booking_id::text||':'||line_position,'date',fixture_date,'supplier',supplier,
        'vessel',vessel,'grade',grade,'quantity',quantity_text,'price',price,'recordedPrice',recorded_price)
        order by fixture_date desc,booking_id desc,line_position),'[]'::jsonb)) from page
  );
end;
$$;

insert into eco_private.platform_versions(component,migration_head) values('live-enquiry-and-price-reads','20261218064500');
