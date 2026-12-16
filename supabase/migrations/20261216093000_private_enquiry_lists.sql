-- The personal register is owner-only for every role and scope, before pagination.
-- The SPC Speed Board and fixture register have separate, role-checked projections.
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
   r.owner_id=actor.id
   and ((scope='lost' and r.disposition='lost')
     or (scope<>'lost' and r.disposition in ('open','postponed')))
   and (scope<>'singapore' or exists(
     select 1 from eco_private.commercial_enquiry_queue q where q.enquiry_id=r.id
   ))
   and (scope <> 'workbench' or not exists (
     select 1 from eco_private.fixture_bookings f where f.enquiry_id=r.id
   ))
   and (ct is null or (r.created_at,r.id)<(ct,cid)) order by r.created_at desc,r.id desc limit n+1
 ), page as (select * from candidates order by created_at desc,id desc limit n)
 select (select coalesce(jsonb_agg(eco_private.commercial_summary(p) order by p.created_at desc,p.id desc),'[]'::jsonb) from page p),
  case when (select count(*) from candidates)>n then (select created_at::text||'|'||id::text from page order by created_at,id limit 1) end into items,next_cursor;
 return jsonb_build_object('items',items,'nextCursor',next_cursor);
end;$$;

update eco_private.platform_versions set migration_head='20261216093000' where component='commercial-enquiries';
