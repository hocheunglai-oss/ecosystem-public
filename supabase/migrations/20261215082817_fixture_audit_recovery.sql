-- The register, editor and restore mutation all resolve visibility here.
-- Preserve imported and live bookings for administrator recovery in the audit log.
create or replace function eco_private.fixture_register_rows(member eco_private.users,p_id uuid default null)
returns table(id uuid,fixture_date date,pending boolean,search_text text,supplier_id uuid,buyer_id uuid,item jsonb,source_item jsonb)
language sql stable set search_path='' as $$
  with history_rows as materialized (
    select f.id,f.booking_group_id,f.source_tab,f.source_row,f.supplier_trader_id,f.buyer_trader_id,
      concat_ws(' ',coalesce(review.vessel,f.vessel),f.imo,st.display_name,bt.display_name,f.account,s.short_name,s.legal_name,
        f.source_labels->>'supplier',f.source_labels->>'supplierTrader',f.source_labels->>'buyerTrader') as search_text,
      jsonb_build_object('id',f.id,'date',f.fixture_date,'supplierTrader',st.display_name,'supplierOffice',f.source_labels->>'supplierOffice',
        'buyerTrader',bt.display_name,'buyerOffice',f.source_labels->>'buyerOffice','account',f.account,'eta',f.eta,
        'vessel',coalesce(review.vessel,f.vessel),'cancelled',coalesce(review.cancelled,false),
        'imo',f.imo,'hsfo',case when 'HSFO'=any(review.removed_grades) then null else coalesce(review.hsfo,f.hsfo) end,
        'vlsfo',case when 'VLSFO'=any(review.removed_grades) then null else coalesce(review.vlsfo,f.vlsfo) end,
        'lsmgo',case when 'LSMGO'=any(review.removed_grades) then null else coalesce(review.lsmgo,f.lsmgo) end,
        'supplierId',s.id,'supplier',s.short_name,'supplierAvailable',s.archived_at is null,
        'price',f.price,'barging',coalesce(review.barging,f.barging)) as item
    from eco_private.fixture_history f
    join eco_private.users st on st.id=f.supplier_trader_id join eco_private.users bt on bt.id=f.buyer_trader_id
    join eco_private.suppliers s on s.id=f.supplier_id
    left join eco_private.fixture_history_source_reviews review on review.fixture_id=f.id
    where (p_id is null or f.booking_group_id=p_id or (f.booking_group_id is null and f.id=p_id))
      and (member.is_admin or member.is_spc_trader or member.id in (f.buyer_trader_id,f.supplier_trader_id))
  ), grouped_history as (
    select booking_group_id,string_agg(search_text,' ') as search_text,
      bool_and((item->>'cancelled')::boolean) as cancelled,
      string_agg(item->>'hsfo',' + ' order by source_tab,source_row) as hsfo,
      string_agg(item->>'vlsfo',' + ' order by source_tab,source_row) as vlsfo,
      string_agg(item->>'lsmgo',' + ' order by source_tab,source_row) as lsmgo,
      jsonb_agg(item-'id'-'date'-'supplierTrader'-'supplierOffice'-'buyerTrader'-'buyerOffice'-'eta'-'vessel'-'imo'
        order by source_tab,source_row) as supply_rows
    from history_rows where booking_group_id is not null group by booking_group_id
  ), imports as (
    select distinct on (coalesce(h.booking_group_id,h.id)) coalesce(h.booking_group_id,h.id) as id,
      h.supplier_trader_id,h.buyer_trader_id,coalesce(g.search_text,h.search_text) as search_text,
      case when g.booking_group_id is null then h.item else h.item||jsonb_build_object(
        'id',g.booking_group_id,'hsfo',g.hsfo,'vlsfo',g.vlsfo,'lsmgo',g.lsmgo,'cancelled',g.cancelled,
        'account',null,'price',null,'barging',null,'supplierId','','supplier','','supplierAvailable',false,
        'supplyRows',g.supply_rows) end as item,
      member.is_admin or (member.id=h.supplier_trader_id and
        not exists(select 1 from eco_private.fixture_history siblings where siblings.booking_group_id=h.booking_group_id
          and siblings.supplier_trader_id<>member.id)) as can_edit
    from history_rows h left join grouped_history g using (booking_group_id)
    order by coalesce(h.booking_group_id,h.id),h.source_tab,h.source_row
  ), rows as (
    select h.id,false as pending,concat_ws(' ',edited.value->>'vessel',edited.value->>'imo',h.search_text,
        edited.details->>'supplyRows') as search_text,
      h.supplier_trader_id as supplier_id,h.buyer_trader_id as buyer_id,
      h.item || (edited.value-'lines'-'schedule') || coalesce(edited.value->'schedule','{}'::jsonb) || edited.details ||
        jsonb_build_object('canEdit',h.can_edit,'deleted',a.deleted_at is not null,
          'sourceCancelled',(h.item->>'cancelled')::boolean,'sourceReinstated',state.reinstated,
          'cancelled',a.cancelled_at is not null or ((h.item->>'cancelled')::boolean and not state.reinstated),
          'cancellation',case when a.cancelled_at is not null then jsonb_build_object(
            'at',a.cancelled_at,'by',u.display_name,'reason',a.cancellation_reason) end) as item,
      h.item as source_item
    from imports h
    left join eco_private.fixture_history_edits a on a.id=h.id
    left join eco_private.users u on u.id=a.cancelled_by
    cross join lateral (
      select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) as value
      from jsonb_each(a.changes) x(k,v)
      where eco_private.fixture_import_fields(h.item)->k=a.source_values->k
    ) patch
    cross join lateral (
      select patch.value,case when patch.value ? 'lines' then eco_private.fixture_import_line_details(patch.value->'lines')
        else '{}'::jsonb end as details
    ) edited
    cross join lateral (
      select case when a.reinstated_source is null then false
        else coalesce(a.reinstated_source=eco_private.fixture_source_cancellation(h.id),false) end as reinstated
    ) state
    where a.deleted_at is null or member.is_admin
    union all
    select b.id,b.confirmed_at is null and b.cancelled_at is null and b.deleted_at is null,
      concat_ws(' ',coalesce(b.vessel_override,e.reviewed->>'vessel'),coalesce(b.imo_override,e.reviewed->>'imo'),st.display_name,bt.display_name,lines.search_text),
      b.supplier_trader_id,b.buyer_trader_id,
      jsonb_build_object('id',b.id,'date',b.fixture_date,
        'status',case when b.confirmed_at is null then 'pending' else 'confirmed' end,'cancelled',b.cancelled_at is not null,
        'supplierTrader',st.display_name,'supplierOffice',b.supplier_office,
        'buyerTrader',bt.display_name,'buyerOffice',b.buyer_office,'eta',b.eta,'etaEnd',b.eta_end,'etaKind',b.eta_kind,
        'vessel',coalesce(b.vessel_override,e.reviewed->>'vessel'),'imo',nullif(coalesce(b.imo_override,e.reviewed->>'imo'),''),
        'hsfo',case when b.confirmed_at is null then requested.hsfo else lines.hsfo end,
        'vlsfo',case when b.confirmed_at is null then requested.vlsfo else lines.vlsfo end,
        'lsmgo',case when b.confirmed_at is null then requested.lsmgo else lines.lsmgo end,
        'account',null,'price',null,'barging',null,'supplierId','','supplier','','supplierAvailable',false,
        'canEdit',member.is_admin or member.id=b.supplier_trader_id,'deleted',b.deleted_at is not null),null
    from eco_private.fixture_bookings b join eco_private.commercial_enquiries e on e.id=b.enquiry_id
    join eco_private.users st on st.id=b.supplier_trader_id join eco_private.users bt on bt.id=b.buyer_trader_id
    left join lateral (
      select trim_scale(sum(l.quantity) filter(where l.grade='HSFO'))::text as hsfo,
        trim_scale(sum(l.quantity) filter(where l.grade='VLSFO'))::text as vlsfo,
        trim_scale(sum(l.quantity) filter(where l.grade='LSMGO'))::text as lsmgo,
        string_agg(concat_ws(' ',s.short_name,s.legal_name,l.account_name),' ') as search_text
      from eco_private.fixture_supply_lines l join eco_private.suppliers s on s.id=l.supplier_id where l.fixture_id=b.id
    ) lines on b.confirmed_at is not null
    left join lateral (
      select max(x->>'quantityText') filter(where x->>'grade'='HSFO') as hsfo,
        max(x->>'quantityText') filter(where x->>'grade'='VLSFO') as vlsfo,
        max(x->>'quantityText') filter(where x->>'grade'='LSMGO') as lsmgo
      from jsonb_array_elements(e.reviewed->'products') x
    ) requested on b.confirmed_at is null
    where (p_id is null or b.id=p_id)
      and (member.is_admin or (b.deleted_at is null and
        (member.id in (b.supplier_trader_id,b.buyer_trader_id) or (b.confirmed_at is not null and member.is_spc_trader))))
  )
  select r.id,(r.item->>'date')::date,r.pending,r.search_text,r.supplier_id,r.buyer_id,
    r.item||jsonb_build_object('supplierOfficeCode',eco_private.fixture_office_code(r.item->>'supplierOffice'),
      'buyerOfficeCode',eco_private.fixture_office_code(r.item->>'buyerOffice')),r.source_item
  from rows r;
$$;

update eco_private.platform_versions set migration_head='20261215082817' where component='commercial-enquiries';
