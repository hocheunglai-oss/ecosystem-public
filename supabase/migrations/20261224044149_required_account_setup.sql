-- A confirmation covers the remaining details while the recorded corrections await review.
-- Approved changes continue to use the existing administrator approval and routing rules.
drop trigger setup_identity on eco_private.users;
create trigger setup_identity after update on eco_private.users for each row
 when (old.password_prompt_dismissed_at is not null and new.password_prompt_dismissed_at is null)
 execute function eco_private.reopen_setup();

create or replace function eco_private.setup_state(m eco_private.users) returns jsonb
language plpgsql stable set search_path='' as $$
declare s eco_private.account_setup; changed timestamptz; pending boolean; groups jsonb;
begin
 select * into s from eco_private.account_setup where user_id=m.id;
 if not found or not m.is_active or m.deleted_at is not null or lower(m.office_id)='credit' then return null; end if;
 select case when action in ('change-password','activate-or-recover') and actor_id=target_id then occurred_at end
 into changed from eco_private.access_audit where target_id=m.id
 and action in ('change-password','activate-or-recover','operator-initial-password','reset-password','create-user')
 order by id desc limit 1;
 select exists(select from eco_private.profile_requests where user_id=m.id and status='pending') into pending;
 select jsonb_agg(g.title order by g.ordinal) into groups from eco_private.whatsapp_routes r
 cross join lateral unnest(array[r.group_name,r.msc_group_name]) with ordinality g(title,ordinal)
 where r.owner_id=m.id and centre='singapore' and enabled_at<=now() and g.title is not null;
 return jsonb_build_object('started',s.started_at is not null,'passwordChanged',changed is not null,
  'pending',coalesce(pending,false),'groups',coalesce(groups,'[]'::jsonb),
  'complete',changed is not null and s.confirmed_at is not null
    and not exists(select from eco_private.access_audit where target_id=m.id
      and action in ('operator-initial-password','reset-password') and occurred_at>s.confirmed_at));
end;$$;
revoke all on function eco_private.setup_state(eco_private.users) from public,anon,authenticated,service_role;

drop function public.eco_confirm_account_setup(bigint,jsonb);
create function public.eco_confirm_account_setup(p_revision bigint,p_groups jsonb,p_pending uuid[] default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare m eco_private.users; state jsonb; pending uuid[];
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 m:=eco_private.admin_writable_member();
 perform 1 from eco_private.whatsapp_routes where owner_id=m.id and centre='singapore' for share;
 state:=eco_private.setup_state(m);
 select coalesce(array_agg(id order by id),'{}'::uuid[]) into pending
 from eco_private.profile_requests where user_id=m.id and status='pending';
 if m.revision is distinct from p_revision or state->'groups' is distinct from p_groups
  or p_pending is distinct from pending
  or not coalesce(state @> '{"started":true,"passwordChanged":true}',false)
 then raise exception 'Setup changed' using errcode='PT409'; end if;
 if not (state->>'complete')::boolean then
  update eco_private.account_setup set confirmed_at=clock_timestamp() where user_id=m.id;
  insert into eco_private.access_audit(actor_id,target_id,action,after_access)
    values(m.id,m.id,'confirm-personal-details',jsonb_build_object('pendingRequests',pending));
 end if;
 return jsonb_build_object('confirmed',true);
end;$$;

revoke all on function public.eco_confirm_account_setup(bigint,jsonb,uuid[]) from public,anon,service_role;
grant execute on function public.eco_confirm_account_setup(bigint,jsonb,uuid[]) to authenticated;

-- Permit only the first password step of a started, non-administrator account.
-- Bind it to a live session issued after enrolment, with the existing hold and revocation logic.
create function public.eco_begin_setup_password(p_user_id uuid,p_session_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare m eco_private.users;
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 select u.* into m from eco_private.users u join eco_private.account_setup a on a.user_id=u.id
 join auth.sessions s on s.user_id=u.id and s.id=p_session_id
 where u.id=p_user_id and not u.is_admin and a.started_at<=s.created_at for update of u;
 if not found or not coalesce(eco_private.setup_state(m) @> '{"started":true,"passwordChanged":false}',false)
 then raise exception 'Sign in again' using errcode='28000'; end if;
 perform eco_private.begin_password_change_v3(p_user_id,p_session_id,p_session_id);
end;$$;
revoke all on function public.eco_begin_setup_password(uuid,uuid) from public,anon,authenticated;
grant execute on function public.eco_begin_setup_password(uuid,uuid) to service_role;
update eco_private.platform_versions set migration_head='20261224044149' where component='administration';
