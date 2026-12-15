-- Exclude booked enquiries before pagination for owners and shared Singapore readers.
create or replace function public.eco_get_commercial_enquiries(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users;row eco_private.commercial_enquiries;eid uuid;inbox uuid;n integer:=25;scope text;ct timestamptz;cid uuid;c text;items jsonb;next_cursor text;
begin
 actor:=eco_private.current_member();perform eco_private.inbox_live(p_query);
 if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then raise exception 'Preview is read only' using errcode='42501';end if;
 perform eco_private.admin_check_keys(p_query,array['dataMode','id','inboxId','scope','limit','cursor']);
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
 if scope not in ('mine','singapore','workbench','lost') then raise exception 'Invalid scope' using errcode='22023';end if;
 if scope='singapore' and not(actor.is_admin or actor.is_spc_trader) then raise exception 'Forbidden' using errcode='42501';end if;
 if p_query ? 'limit' then
  if jsonb_typeof(p_query->'limit') is distinct from 'number' or p_query->>'limit' !~ '^[1-9][0-9]?$' then raise exception 'Invalid limit' using errcode='22023';end if;
  n:=(p_query->>'limit')::integer;if n>50 then raise exception 'Invalid limit' using errcode='22023';end if;
 end if;
 if p_query ? 'cursor' then
  c:=eco_private.inbox_text(p_query,'cursor',1,100);
  if c !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9:.+Z-]+\|[0-9a-f-]{36}$' then raise exception 'Invalid cursor' using errcode='22023';end if;
  begin ct:=split_part(c,'|',1)::timestamptz;cid:=split_part(c,'|',2)::uuid;exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then raise exception 'Invalid cursor' using errcode='22023';end;
  if not isfinite(ct) then raise exception 'Invalid cursor' using errcode='22023';end if;
 end if;
 with candidates as materialized (
  select r.* from eco_private.commercial_enquiries r where
   ((scope in ('mine','workbench') and r.owner_id=actor.id and r.disposition in ('open','postponed'))
     or (scope in ('singapore','workbench') and (actor.is_admin or actor.is_spc_trader)
       and r.disposition in ('open','postponed') and exists(select 1 from eco_private.commercial_enquiry_queue q where q.enquiry_id=r.id))
     or (scope='lost' and r.disposition='lost' and (r.owner_id=actor.id
       or (actor.is_admin or actor.is_spc_trader) and r.port->>'countryCode'='SG')))
   and (scope <> 'workbench' or not exists (
     select 1 from eco_private.fixture_bookings f where f.enquiry_id=r.id
   ))
   and (ct is null or (r.created_at,r.id)<(ct,cid)) order by r.created_at desc,r.id desc limit n+1
 ), page as (select * from candidates order by created_at desc,id desc limit n)
 select (select coalesce(jsonb_agg(eco_private.commercial_summary(p) order by p.created_at desc,p.id desc),'[]'::jsonb) from page p),
  case when (select count(*) from candidates)>n then (select created_at::text||'|'||id::text from page order by created_at,id limit 1) end into items,next_cursor;
 return jsonb_build_object('items',items,'nextCursor',next_cursor);
end;$$;

-- Only the buyer may change a pending assignment. Keep the enquiry link private.
create or replace function public.eco_get_fixtures(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users; booking eco_private.fixture_bookings; detail jsonb;
begin
  actor:=eco_private.current_member();
  perform eco_private.inbox_live(p_query);
  perform eco_private.assert_preview_writable(actor.id,(auth.jwt()->>'session_id')::uuid);
  perform eco_private.admin_check_keys(p_query,array['dataMode','options','id']);
  if p_query->'options'='true'::jsonb and not (p_query ? 'id') then
    return jsonb_build_object(
      'traders',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'name',u.display_name,'office',o.name) order by u.display_name,u.id)
        from eco_private.users u join eco_private.offices o on o.id=u.office_id
        where u.is_spc_trader and u.is_active and u.activated_at is not null and u.deleted_at is null and u.access_hold_request is null),'[]'::jsonb),
      'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name) order by o.name)
        from eco_private.offices o where o.id<>'CREDIT'),'[]'::jsonb),
      'quantityReview',eco_private.fixture_quantity_review());
  end if;
  if p_query ? 'options' then raise exception 'Invalid fixture query' using errcode='22023'; end if;
  select * into booking from eco_private.fixture_bookings where id=eco_private.inbox_uuid(p_query,'id') and deleted_at is null;
  if not found or not (actor.is_admin or actor.id in (booking.buyer_trader_id,booking.supplier_trader_id)
      or (booking.confirmed_at is not null and actor.is_spc_trader)) then
    raise exception 'Fixture not found' using errcode='PT404';
  end if;
  detail:=eco_private.fixture_details(booking,actor);
  if detail->'cancellation'->'reason'='null'::jsonb then
    detail:=jsonb_set(detail,'{cancellation,reason}','""'::jsonb);
  end if;
  if actor.id=booking.buyer_trader_id and booking.confirmed_at is null then
    detail:=detail||jsonb_build_object('enquiryId',booking.enquiry_id);
  end if;
  return detail;
end;
$$;

-- Use Singapore profile short names while retaining existing historical selections.
create or replace function public.eco_get_fixture_editor(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users; editor jsonb;
begin
  actor:=eco_private.current_member();
  perform eco_private.assert_preview_writable(actor.id,(auth.jwt()->>'session_id')::uuid);
  editor:=eco_private.fixture_editor(actor,p_id);
  return editor||jsonb_build_object(
    'quantityReview',eco_private.fixture_quantity_review(),
    'accounts',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]'::jsonb)
      from eco_private.offices where id<>'CREDIT'),
    'suppliers',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) order by s.name,s.id),'[]'::jsonb)
      from (
        select id,case when country_code='SG' then coalesce(nullif(btrim(short_name),''),legal_name) else legal_name end as name
        from eco_private.suppliers p
        where (country_code='SG' and archived_at is null and closed_at is null)
          or exists(select 1 from jsonb_array_elements(editor->'fields'->'lines') x where x->>'supplierId'=p.id::text)
      ) s));
end;
$$;

update eco_private.platform_versions set migration_head='20261215040153' where component='commercial-enquiries';
