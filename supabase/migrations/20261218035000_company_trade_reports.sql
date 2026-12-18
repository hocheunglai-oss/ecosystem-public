-- Company visibility is a property of the projection, never a user role.
-- Preserve the existing two-argument editor/legacy read and the one-argument
-- vessel-history read. Only the compact register and port reports opt in.
do $migration$
declare
  rows_sql text := pg_get_functiondef('eco_private.fixture_register_rows(eco_private.users,uuid)'::regprocedure);
  review_sql text := pg_get_functiondef('eco_private.fixture_register_with_review(eco_private.users)'::regprocedure);
  history_gate text := 'member.is_admin or member.is_spc_trader or member.id in (f.buyer_trader_id,f.supplier_trader_id)';
  booking_gate text := 'member.id in (b.supplier_trader_id,b.buyer_trader_id) or (b.confirmed_at is not null and member.is_spc_trader)';
begin
  if strpos(rows_sql,'p_id uuid DEFAULT NULL::uuid)')=0 or strpos(rows_sql,history_gate)=0 or strpos(rows_sql,booking_gate)=0
    or strpos(review_sql,'fixture_register_with_review(p_actor eco_private.users)')=0
    or strpos(review_sql,'from eco_private.fixture_register_rows(p_actor) r')=0 then
    raise exception 'Unexpected register visibility definition';
  end if;
  rows_sql := replace(rows_sql,'p_id uuid DEFAULT NULL::uuid)','p_id uuid, company_report boolean)');
  rows_sql := replace(rows_sql,history_gate,'company_report or '||history_gate);
  -- Keep the non-admin deleted_at guard outside the expanded booking filter.
  rows_sql := replace(rows_sql,booking_gate,'company_report or '||booking_gate);
  execute rows_sql;
  review_sql := replace(review_sql,'fixture_register_with_review(p_actor eco_private.users)',
    'fixture_register_with_review(p_actor eco_private.users, company_report boolean)');
  execute replace(review_sql,'from eco_private.fixture_register_rows(p_actor) r',
    'from eco_private.fixture_register_rows(p_actor,null,company_report) r');
end;
$migration$;
revoke all on function eco_private.fixture_register_rows(eco_private.users,uuid,boolean),
  eco_private.fixture_register_with_review(eco_private.users,boolean) from public,anon,authenticated,service_role;

create or replace function eco_private.fixture_register_rows(member eco_private.users,p_id uuid default null)
returns table(id uuid,fixture_date date,pending boolean,search_text text,supplier_id uuid,buyer_id uuid,item jsonb,source_item jsonb)
language sql stable set search_path='' as $$
  select * from eco_private.fixture_register_rows(member,p_id,false);
$$;
create or replace function eco_private.fixture_register_with_review(p_actor eco_private.users)
returns table(id uuid,fixture_date date,pending boolean,search_text text,supplier_id uuid,buyer_id uuid,
  item jsonb,missing_buy_price boolean,include_in_statistics boolean)
language sql stable set search_path='' as $$
  select * from eco_private.fixture_register_with_review(p_actor,false);
$$;

-- Keep the existing privilege, preview, eligibility and pagination guards.
do $migration$
declare
  register_sql text := pg_get_functiondef('public.eco_list_fixture_register(jsonb)'::regprocedure);
  lines_sql text := pg_get_functiondef('eco_private.port_fixture_lines(eco_private.users,jsonb,date,date)'::regprocedure);
  report_sql text := pg_get_functiondef('public.eco_read_port_fixtures(text,text,text,integer)'::regprocedure);
begin
  if strpos(register_sql,'fixture_register_with_review(actor)')=0
    or strpos(register_sql,'r.pending,r.search_text,r.supplier_id')=0
    or strpos(lines_sql,'fixture_register_with_review(member)')=0
    or strpos(report_sql,'fixture_register_rows(member,l.booking_id)')=0
    or strpos(report_sql,'''personal'',not (member.is_admin or member.is_spc_trader)')=0 then
    raise exception 'Unexpected port report definition';
  end if;
  -- Only match displayed values on another office's summary. Searching the
  -- legacy record would also match source labels, accounts and supply lines.
  register_sql := replace(register_sql,'r.pending,r.search_text,r.supplier_id',
    $search$r.pending,case when compact and not (actor.is_admin or actor.is_spc_trader
        or actor.id in (r.supplier_id,r.buyer_id))
      then concat_ws(' ',r.item->>'vessel',r.item->>'imo',r.item->>'supplierTrader',r.item->>'buyerTrader',
        so.name,bo.name,r.item->>'eta',r.item->>'etaEnd',r.item->>'hsfo',r.item->>'vlsfo',r.item->>'lsmgo')
      else r.search_text end as search_text,r.supplier_id$search$);
  execute replace(register_sql,'fixture_register_with_review(actor)','fixture_register_with_review(actor,compact)');
  execute replace(lines_sql,'fixture_register_with_review(member)','fixture_register_with_review(member,true)');
  report_sql := replace(report_sql,'fixture_register_rows(member,l.booking_id)','fixture_register_rows(member,l.booking_id,true)');
  execute replace(report_sql,'''personal'',not (member.is_admin or member.is_spc_trader)','''personal'',false');
end;
$migration$;

-- A distinct report scope leaves every personal scope, detail and inbox lookup
-- owner-only. No dispatch, batch, buyer, source, fixture or private note joins.
do $migration$
declare
  original text := pg_get_functiondef('public.eco_get_commercial_enquiries(jsonb)'::regprocedure);
  allowed text := $old$scope not in ('mine','singapore','workbench','lost')$old$;
  old_filter text := $old$   r.owner_id=actor.id
   and ((scope='lost' and r.disposition='lost')
     or (scope<>'lost' and r.disposition in ('open','postponed')))$old$;
  new_filter text := $new$   case when scope='lost-records' then r.status='confirmed' and r.disposition='lost'
     else r.owner_id=actor.id and ((scope='lost' and r.disposition='lost')
       or (scope<>'lost' and r.disposition in ('open','postponed'))) end$new$;
  projection text := $new$case when scope='lost-records' then jsonb_build_object(
    'id',p.id,'reference','ECO-'||lpad(p.reference_number::text,greatest(8,length(p.reference_number::text)),'0'),
    'revision',p.revision,'status',p.status,'outcome',p.disposition,'ownerId',p.owner_id,'ownerName',p.owner_name,
    'vessel',p.reviewed->'vessel','imo',p.reviewed->'imo','eta',p.reviewed->'eta','products',coalesce((
      select jsonb_agg(jsonb_build_object('grade',line->>'grade','quantityText',line->>'quantityText') order by lines.n)
      from jsonb_array_elements(p.reviewed->'products') with ordinality as lines(line,n)),'[]'::jsonb),
    'port',case when p.port is not null then jsonb_build_object('id',p.port->>'id','countryCode',p.port->>'countryCode',
      'countryName',p.port->>'countryName','portName',p.port->>'portName') end,'lostReason',p.lost_reason,'queue',null,'createdAt',p.created_at,'confirmedAt',p.confirmed_at,'updatedAt',p.updated_at)
    else eco_private.commercial_summary(p) end$new$;
begin
  if strpos(original,allowed)=0 or strpos(original,old_filter)=0 or strpos(original,'eco_private.commercial_summary(p)')=0 then
    raise exception 'Unexpected personal enquiry definition';
  end if;
  original := replace(original,allowed,$new$scope not in ('mine','singapore','workbench','lost','lost-records')$new$);
  original := replace(original,old_filter,new_filter);
  execute replace(original,'eco_private.commercial_summary(p)',projection);
end;
$migration$;

insert into eco_private.platform_versions(component,migration_head) values('company-trade-reports','20261218035000');
