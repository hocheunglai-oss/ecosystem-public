-- End only sessions left in a role projection. They cannot silently acquire live write access.
-- Keep the original access audit and all account and business records.
select pg_catalog.pg_advisory_xact_lock(1857,2026);
insert into eco_private.revoked_sessions(session_id,user_id)
 select session_id,user_id from eco_private.role_previews on conflict(session_id) do nothing;

create function public.eco_origin_session_id() returns uuid
language plpgsql security definer set search_path='' as $$
begin
  perform eco_private.current_member();
  return (auth.jwt()->>'session_id')::uuid;
end;$$;
revoke all on function public.eco_origin_session_id() from public,anon,authenticated,service_role;
grant execute on function public.eco_origin_session_id() to authenticated;

-- The previous server reads its original session ID here before reauthentication.
-- Keep this read-only response during the rollback window. No identity selection is possible.
create or replace function public.eco_preview_state() returns jsonb
language sql set search_path='' as $$
 select jsonb_build_object('sessionId',public.eco_origin_session_id(),'preview',null);
$$;
drop function public.eco_set_preview(text,text), public.eco_preview_options();
drop function eco_private.set_preview(text,text), eco_private.preview_options(),
 eco_private.preview_state(), eco_private.preview_json(uuid);

alter function eco_private.assert_preview_writable(uuid,uuid) rename to assert_active_session;
alter function eco_private.update_user_before_preview(jsonb) rename to update_user_checked;
alter function eco_private.list_users_before_preview() rename to list_users_checked;
alter function eco_private.finish_activation_before_preview() rename to finish_activation_checked;
alter function eco_private.dismiss_password_prompt_before_preview() rename to dismiss_password_prompt_checked;
CREATE OR REPLACE FUNCTION eco_private.assert_active_session(p_user_id uuid, p_session_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_session_id is null or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_user_id and (not_after is null or not_after>now()))
    or exists(select 1 from eco_private.revoked_sessions where session_id=p_session_id) then raise exception 'Unauthorized' using errcode='28000'; end if;
end; $function$;

CREATE OR REPLACE FUNCTION eco_private.profile_tabs_result(p_target jsonb, p_actor uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select jsonb_build_object('target',p_target,
 'shared',coalesce((select jsonb_build_object('revision',revision,'tabs',tabs) from eco_private.profile_tab_collections where target_kind=p_target->>'kind' and target_id=p_target->>'id' and owner_id='00000000-0000-0000-0000-000000000000'),jsonb_build_object('revision',0,'tabs','[]'::jsonb)),
 'private',coalesce((select jsonb_build_object('revision',revision,'tabs',tabs) from eco_private.profile_tab_collections where target_kind=p_target->>'kind' and target_id=p_target->>'id' and owner_id=p_actor),jsonb_build_object('revision',0,'tabs','[]'::jsonb)));
$function$;
revoke all on function eco_private.profile_tabs_result(jsonb,uuid) from public,anon,authenticated,service_role;

-- Keep the exact deployed contracts, grants, owner checks and lock ordering.
-- Only remove the retired predicates in these named routines. Reject schema drift.
do $retire$
declare routine record; ddl text; changed integer := 0;
begin
  for routine in select oid,proname from pg_proc
   where pronamespace in ('public'::regnamespace,'eco_private'::regnamespace)
     and proname in (
       'admin_can_read_all','admin_read_member','admin_writable_member',
       'begin_admin_operation_v2','begin_password_change_v3','complete_reviewed_email',
       'delete_user','dismiss_password_prompt','eco_enquiry_vessel_history',
       'eco_finish_parser_ai','eco_finish_parser_review','eco_get_commercial_enquiries',
       'eco_get_email_batch','eco_get_fixture_editor','eco_get_fixtures',
       'eco_get_spc_speed_board','eco_inbox_health','eco_list_enquiry_inbox',
       'eco_list_fixture_register','eco_list_profile_requests','eco_read_port_fixtures',
       'eco_read_supplier_board','eco_review_profile_change','eco_whatsapp_route',
       'finish_activation','list_phone_requests','list_profile_tabs',
       'list_users','location_service_member','mutate_profile_tabs',
       'parser_review_member','profile_target_check','request_phone_change',
       'review_phone_change','update_user'
     ) and prokind='f' and prosrc ilike '%preview%'
  loop
    ddl:=pg_get_functiondef(routine.oid);
    ddl:=replace(ddl,$old$ and not exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id' and role<>'admin')$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id' and role<>'admin') then raise exception 'Forbidden' using errcode='42501'; end if;$old$,'');
    ddl:=replace(ddl,$old$eco_private.assert_preview_writable($old$,$new$eco_private.assert_active_session($new$);
    ddl:=replace(ddl,$old$delete from eco_private.role_previews where user_id=p_target_id;$old$,'');
    ddl:=replace(ddl,$old$_before_preview($old$,$new$_checked($new$);
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Preview is read only' using errcode='42501';
  end if;$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then raise exception 'Preview is read only' using errcode='42501';end if;$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
  raise exception 'Preview is read only' using errcode='42501';
 end if;$old$,'');
    ddl:=replace(ddl,$old$or exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') $old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=m.id and session_id::text=auth.jwt()->>'session_id') then raise exception 'Forbidden' using errcode='42501'; end if;$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=m.id and session_id::text=auth.jwt()->>'session_id') then return jsonb_build_object('items','[]'::jsonb,'nextCursor',null,'unreadCount',0); end if;$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Shared fixtures are unavailable in preview' using errcode='42501';
  end if;$old$,'');
    ddl:=replace(ddl,$old$ and eco_private.preview_json((auth.jwt()->>'session_id')::uuid) is null$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=member.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Shared fixture reports are unavailable in preview' using errcode='42501';
  end if;$old$,'');
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where user_id=member.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Preview is read only' using errcode='42501';
  end if;$old$,'');
    ddl:=replace(ddl,$old$preview:=exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id' and user_id=actor.id);$old$,'');
    ddl:=replace(ddl,$old$;preview boolean;$old$,$new$;$new$);
    ddl:=replace(ddl,$old$profile_tabs_result(target,actor.id,preview)$old$,$new$profile_tabs_result(target,actor.id)$new$);
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id' and role<>'admin') then
    raise exception 'Forbidden' using errcode='42501';
  end if;$old$,'');
    ddl:=replace(ddl,$old$and preview was checked above$old$,$new$and the session was checked above$new$);
    ddl:=replace(ddl,$old$profile_tabs_result(target,actor.id,false)$old$,$new$profile_tabs_result(target,actor.id)$new$);
    ddl:=replace(ddl,$old$if exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id') then raise exception 'Forbidden' using errcode='42501';end if;$old$,'');
    ddl:=replace(ddl,$old$or exists(select 1 from eco_private.role_previews where session_id::text=auth.jwt()->>'session_id' and user_id=auth.uid())$old$,'');
    if ddl ilike '%preview%' or ddl=pg_get_functiondef(routine.oid) then
      raise exception 'Unexpected routine definition %',routine.proname;
    end if;
    execute ddl;
    changed:=changed+1;
  end loop;
  if changed<>35 or exists (
    select 1 from pg_proc where pronamespace in ('public'::regnamespace,'eco_private'::regnamespace)
    and prosrc ~* '(role_previews|assert_preview_writable|before_preview|preview_json)'
  ) then raise exception 'Unexpected account routine dependencies'; end if;
end;$retire$;

drop function eco_private.profile_tabs_result(jsonb,uuid,boolean);
drop table eco_private.role_previews;
update eco_private.platform_versions set migration_head='20261221043000' where component='administration';
