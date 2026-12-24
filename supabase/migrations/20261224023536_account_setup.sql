-- Private rollout roster. No account is enrolled by this migration.
create table eco_private.account_setup (
 user_id uuid primary key references eco_private.users(id) on delete cascade,
 started_at timestamptz,
 confirmed_at timestamptz,
 check (confirmed_at is null or started_at is not null)
);
alter table eco_private.account_setup enable row level security;
revoke all on eco_private.account_setup from public,anon,authenticated,service_role;

create index setup_password_events on eco_private.access_audit(target_id,id desc)
 where action in ('change-password','activate-or-recover','operator-initial-password','reset-password','create-user');

-- Dismissing a suggestion or changing a password as an administrator never counts.
create function eco_private.setup_state(m eco_private.users) returns jsonb
language plpgsql stable set search_path='' as $$
declare s eco_private.account_setup; changed timestamptz; last_request timestamptz; pending boolean; groups jsonb;
begin
 select * into s from eco_private.account_setup where user_id=m.id;
 if not found or not m.is_active or m.deleted_at is not null or lower(m.office_id)='credit' then return null; end if;
 select case when action in ('change-password','activate-or-recover') and actor_id=target_id then occurred_at end
 into changed from eco_private.access_audit where target_id=m.id
 and action in ('change-password','activate-or-recover','operator-initial-password','reset-password','create-user')
 order by id desc limit 1;
 select bool_or(status='pending'), max(reviewed_at) filter(where status='approved')
 into pending,last_request from eco_private.profile_requests where user_id=m.id;
 select jsonb_agg(g.title order by g.ordinal) into groups from eco_private.whatsapp_routes r
 cross join lateral unnest(array[r.group_name,r.msc_group_name]) with ordinality g(title,ordinal)
 where r.owner_id=m.id and centre='singapore' and enabled_at<=now() and g.title is not null;
 return jsonb_build_object('started',s.started_at is not null,'passwordChanged',changed is not null,
  'pending',coalesce(pending,false),'groups',coalesce(groups,'[]'::jsonb),
  'complete',changed is not null and s.confirmed_at is not null and not coalesce(pending,false)
    and (last_request is null or last_request<=s.confirmed_at)
    and not exists(select from eco_private.access_audit where target_id=m.id
      and action in ('operator-initial-password','reset-password') and occurred_at>s.confirmed_at));
end;$$;
revoke all on function eco_private.setup_state(eco_private.users) from public,anon,authenticated,service_role;

-- Reset and significant identity changes invalidate a previous confirmation.
create function eco_private.reopen_setup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update eco_private.account_setup set confirmed_at=null where user_id=new.id and confirmed_at is not null;
 return new;
end;$$;
revoke all on function eco_private.reopen_setup() from public,anon,authenticated,service_role;
create trigger setup_identity after update on eco_private.users for each row
 when (old.display_name is distinct from new.display_name or old.phone is distinct from new.phone
  or old.email is distinct from new.email or old.office_id is distinct from new.office_id
  or (old.password_prompt_dismissed_at is not null and new.password_prompt_dismissed_at is null))
 execute function eco_private.reopen_setup();

create or replace function eco_private.current_user_json() returns jsonb
language plpgsql security definer set search_path='' as $$
declare m eco_private.users; state jsonb;
begin
 m:=eco_private.current_member();
 state:=eco_private.setup_state(m);
 return eco_private.present_user(m)||jsonb_build_object('capabilities',eco_private.member_owner_capabilities(m))
  ||case when (state->>'started')::boolean and not (state->>'complete')::boolean
    then jsonb_build_object('setup',state) else '{}'::jsonb end;
end;$$;

create function public.eco_confirm_account_setup(p_revision bigint,p_groups jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m eco_private.users; state jsonb;
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 m:=eco_private.admin_writable_member();
 perform 1 from eco_private.whatsapp_routes where owner_id=m.id and centre='singapore' for share;
 state:=eco_private.setup_state(m);
 if m.revision is distinct from p_revision or state->'groups' is distinct from p_groups
  or not coalesce(state @> '{"started":true,"passwordChanged":true,"pending":false}',false)
 then raise exception 'Setup changed' using errcode='PT409'; end if;
 if not (state->>'complete')::boolean then
  update eco_private.account_setup set confirmed_at=clock_timestamp() where user_id=m.id;
  insert into eco_private.access_audit(actor_id,target_id,action) values(m.id,m.id,'confirm-personal-details');
 end if;
 return jsonb_build_object('confirmed',true);
end;$$;

create function public.eco_account_setup_roster(p_start uuid[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; changed integer;
begin
 if p_start is not null then perform pg_catalog.pg_advisory_xact_lock(1857,2026); end if;
 actor:=eco_private.require_admin();
 if p_start is not null then
  if cardinality(p_start)=0 then raise exception 'Empty selection' using errcode='22023'; end if;
  with activated as (
   update eco_private.account_setup s set started_at=now() from eco_private.users u
    where s.user_id=u.id and s.started_at is null and u.id=any(p_start) and u.is_active
    and u.deleted_at is null and u.activated_at is not null and lower(u.office_id)<>'credit'
    returning s.user_id
  ) insert into eco_private.access_audit(actor_id,target_id,action)
     select actor.id,user_id,'request-account-setup' from activated;
  get diagnostics changed = row_count;
  if changed<>cardinality(p_start) then raise exception 'Roster changed' using errcode='PT409'; end if;
 end if;
 return jsonb_build_object('items',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,
    'name',u.display_name,'email',u.email,'state',eco_private.setup_state(u)-'groups') order by u.display_name,u.id)
   from eco_private.account_setup s join eco_private.users u on u.id=s.user_id
   where u.deleted_at is null and u.is_active and u.activated_at is not null and lower(u.office_id)<>'credit'),'[]'::jsonb));
end;$$;
revoke all on function public.eco_confirm_account_setup(bigint,jsonb),public.eco_account_setup_roster(uuid[]) from public,anon,service_role;
grant execute on function public.eco_confirm_account_setup(bigint,jsonb),public.eco_account_setup_roster(uuid[]) to authenticated;
update eco_private.platform_versions set migration_head='20261224023536' where component='administration';
