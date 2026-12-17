-- Auth can update the address and its review marker in separate statements.
-- Check the old sign-in address when authorizing, then check the final confirmed
-- address and marker inside the same Auth transaction, before it can commit.
do $migration$
declare
 original text:=pg_get_functiondef('public.eco_review_profile_change(uuid,text)'::regprocedure);
 anchor text:=$old$     update eco_private.profile_requests set email_actor=actor.id,email_session=(auth.jwt()->>'session_id')::uuid,$old$;
 guard text:=$new$     if not exists(select from auth.users u where u.id=r.user_id and lower(u.email)=lower(r.old_value)
       and u.email_confirmed_at is not null) then
       raise exception 'Stale request' using errcode='PT409';
     end if;
$new$;
begin
 if strpos(original,anchor)=0 then raise exception 'Unexpected profile review definition';end if;
 execute replace(original,anchor,guard||anchor);
end;$migration$;

create or replace function eco_private.complete_reviewed_email() returns trigger
language plpgsql security definer set search_path='' as $$
declare r eco_private.profile_requests; actor eco_private.users;
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 select p.* into strict r from eco_private.profile_requests p join auth.users u on u.id=p.user_id
 where p.id=(new.raw_app_meta_data->>'eco_email_review')::uuid and p.user_id=new.id
   and p.status='pending' and p.field='Email' and p.email_until>clock_timestamp()
   and lower(old.email) in (lower(p.old_value),lower(p.new_value))
   and u.email=p.new_value and u.email_confirmed_at is not null
   and u.raw_app_meta_data->>'eco_email_review'=p.id::text
 for update of p;
 actor:=eco_private.require_admin_session(r.email_actor,r.email_session);
 perform eco_private.assert_preview_writable(actor.id,r.email_session);
 update eco_private.users set email=r.new_value,revision=revision+1,updated_at=now()
 where id=r.user_id and email=r.old_value and is_active and activated_at is not null and deleted_at is null and access_hold_request is null;
 if not found then raise exception 'Stale request' using errcode='PT409'; end if;
 perform eco_private.finish_profile_review(r,actor,'approved');
 return new;
end;$$;

drop trigger eco_reviewed_email on auth.users;
create constraint trigger eco_reviewed_email after update of raw_app_meta_data on auth.users
 deferrable initially deferred for each row
 when (new.raw_app_meta_data->>'eco_email_review' is not null and
       new.raw_app_meta_data->>'eco_email_review' is distinct from old.raw_app_meta_data->>'eco_email_review')
 execute function eco_private.complete_reviewed_email();

update eco_private.platform_versions set migration_head='20261217123700' where component='administration';
