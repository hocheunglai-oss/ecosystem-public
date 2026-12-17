-- The oldest pending work must be overdue AND no message may have progressed.
-- A new arrival or a device heartbeat alone cannot clear the warning.
create index whatsapp_dispatch_progress on eco_private.whatsapp_deliveries (centre, updated_at desc)
  where status in ('sent','failed_before_send','manual_review','claimed','sending');

create or replace function public.eco_list_enquiry_inbox(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare m eco_private.users; n integer:=25; ct timestamptz; cid uuid; c text; result jsonb; next_cursor text;
begin
 m:=eco_private.current_member();
 perform eco_private.admin_check_keys(p_query,array['dataMode','limit','cursor']); perform eco_private.inbox_live(p_query);
 if p_query ? 'limit' then
  if jsonb_typeof(p_query->'limit') is distinct from 'number' or p_query->>'limit' !~ '^[1-9][0-9]?$' then raise exception 'Invalid inbox limit' using errcode='22023'; end if;
  n:=(p_query->>'limit')::integer; if n>50 then raise exception 'Invalid inbox limit' using errcode='22023'; end if;
 end if;
 if p_query ? 'cursor' then
  c:=eco_private.inbox_text(p_query,'cursor',1,100);
  if c !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9:.+Z-]+\|[0-9a-f-]{36}$' then raise exception 'Invalid inbox cursor' using errcode='22023'; end if;
  begin ct:=split_part(c,'|',1)::timestamptz; cid:=split_part(c,'|',2)::uuid;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then raise exception 'Invalid inbox cursor' using errcode='22023'; end;
  if not isfinite(ct) then raise exception 'Invalid inbox cursor' using errcode='22023'; end if;
 end if;
 if exists(select 1 from eco_private.role_previews where user_id=m.id and session_id::text=auth.jwt()->>'session_id') then return jsonb_build_object('items','[]'::jsonb,'nextCursor',null,'unreadCount',0); end if;
 select coalesce(jsonb_agg(eco_private.inbox_item(q) order by q.ingested_at desc,q.id desc),'[]'::jsonb) into result
 from (select * from eco_private.inbox_messages where owner_id=m.id and status='accepted' and (ct is null or (ingested_at,id)<(ct,cid)) order by ingested_at desc,id desc limit n) q;
 if exists(select 1 from eco_private.inbox_messages where owner_id=m.id and status='accepted' and (ct is null or (ingested_at,id)<(ct,cid)) offset n limit 1) then
  select ingested_at::text||'|'||id::text into next_cursor from eco_private.inbox_messages where owner_id=m.id and status='accepted' and (ct is null or (ingested_at,id)<(ct,cid)) order by ingested_at desc,id desc offset n-1 limit 1;
 end if;
 result:=jsonb_build_object('items',result,'nextCursor',next_cursor,'unreadCount',eco_private.inbox_unread(m.id));
 if m.is_admin and exists (
   select 1 from eco_private.whatsapp_deliveries
   where centre='singapore' and status in ('queued','claimed','sending')
     and updated_at < statement_timestamp() - interval '1 minute'
 ) and not exists (
   select 1 from eco_private.whatsapp_deliveries
   where centre='singapore' and status in ('sent','failed_before_send','manual_review','claimed','sending')
     and updated_at >= statement_timestamp() - interval '1 minute'
 ) then
  result:=result || '{"dispatcherStalled":true}'::jsonb;
 end if;
 return result;
end;$$;

update eco_private.platform_versions set migration_head='20261217090400' where component='enquiry-inbox';
