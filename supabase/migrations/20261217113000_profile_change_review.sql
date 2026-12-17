-- Personal details are reviewed separately from feedback. Keep the existing phone
-- workflow (including supersession on direct edits) as the authority for phones.
create table eco_private.profile_requests (
 id uuid primary key,
 user_id uuid not null references eco_private.users(id) on delete cascade,
 field text not null check(field in ('Name','Office','Email','SPC WhatsApp group','WhatsApp phone')),
 old_value text not null, new_value text not null,
 status text not null default 'pending' check(status in ('pending','approved','declined','superseded')),
 requested_at timestamptz not null default now(), reviewed_at timestamptz, reviewed_by uuid,
 email_actor uuid, email_session uuid, email_until timestamptz,
 mail_state text not null default 'pending' check(mail_state in ('pending','sending','accepted','failed','unconfirmed')),
 mail_after timestamptz default now(), mail_attempts integer not null default 0, mail_claim uuid
);
alter table eco_private.profile_requests enable row level security;
revoke all on eco_private.profile_requests from public,anon,authenticated,service_role;
create unique index profile_request_open on eco_private.profile_requests(user_id,field) where status='pending';

create function eco_private.profile_value(u eco_private.users, field text) returns text
language sql stable set search_path='' as $$
 select case field when 'Name' then u.display_name when 'Email' then u.email when 'WhatsApp phone' then u.phone
  when 'Office' then (select name from eco_private.offices where id=u.office_id)
  when 'SPC WhatsApp group' then (select group_name from eco_private.whatsapp_routes where owner_id=u.id and centre='singapore') end;
$$;
create function eco_private.present_profile_request(r eco_private.profile_requests) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',r.id,'userId',r.user_id,'displayName',u.display_name,'officeName',coalesce(o.name,''),
  'email',u.email,'field',r.field,'currentValue',r.old_value,'requestedValue',r.new_value,
  'status',r.status,'requestedAt',r.requested_at,'reviewedAt',r.reviewed_at,'reviewedBy',r.reviewed_by)
  || case when r.field='WhatsApp phone' then jsonb_build_object('currentPhone',r.old_value,'requestedPhone',r.new_value) else '{}'::jsonb end
 from eco_private.users u left join eco_private.offices o on o.id=u.office_id where u.id=r.user_id;
$$;
create function eco_private.sync_phone_request() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
   insert into eco_private.profile_requests(id,user_id,field,old_value,new_value,requested_at)
   values(new.id,new.user_id,'WhatsApp phone',new.current_phone,new.requested_phone,new.requested_at);
 else
   update eco_private.profile_requests set status=new.status,reviewed_at=new.reviewed_at,reviewed_by=new.reviewed_by
   where id=new.id and user_id=new.user_id and field='WhatsApp phone';
 end if;
 return new;
end;$$;
create trigger profile_phone after insert or update of status on eco_private.phone_change_requests
 for each row execute function eco_private.sync_phone_request();
insert into eco_private.profile_requests(id,user_id,field,old_value,new_value,status,requested_at,reviewed_at,reviewed_by)
 select id,user_id,'WhatsApp phone',current_phone,requested_phone,status,requested_at,reviewed_at,reviewed_by
 from eco_private.phone_change_requests;

-- Retain the legacy source and audit IDs. Only the latest outstanding request
-- per field is actionable. Closed history must never generate email.
with legacy as (
 select f.*,split_part(f.title,' · ',2) as field,
 row_number() over(partition by f.submitter_id,f.title order by f.created_at desc,f.id) as pos
 from eco_private.feedback f where f.category='profile-change' and f.deleted_at is null and f.status in ('new','in-progress')
)
insert into eco_private.profile_requests(id,user_id,field,old_value,new_value,status,requested_at)
 select l.id,u.id,l.field,coalesce(eco_private.profile_value(u,l.field),''),trim(l.description),
 case when l.pos=1 and u.is_active and u.deleted_at is null then 'pending' else 'superseded' end,l.created_at
 from legacy l join eco_private.users u on u.id=l.submitter_id;
update eco_private.feedback set deleted_at=now(),resolution_mail_state=null
 where category='profile-change' and deleted_at is null;

create function public.eco_list_profile_requests() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; show_all boolean;
begin
 actor:=eco_private.current_member();
 show_all:=actor.is_admin and eco_private.preview_json((auth.jwt()->>'session_id')::uuid) is null;
 return jsonb_build_object('requests',coalesce((
  select jsonb_agg(eco_private.present_profile_request(p) order by (p.status='pending') desc,p.requested_at desc,p.id)
  from eco_private.profile_requests p where (p.status='pending' and (show_all or p.user_id=actor.id))
    or p.id in (select id from eco_private.profile_requests where user_id=actor.id order by requested_at desc,id limit 20)
 ),'[]'::jsonb),'offices',(select jsonb_agg(name order by name) from eco_private.offices));
end;$$;

create function public.eco_request_profile_change(p_id uuid,p_field text,p_value text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; r eco_private.profile_requests; prior text; proposed text:=trim(p_value);
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 actor:=eco_private.admin_writable_member();
 if p_id is null or p_field is null or p_field not in ('Name','Office','Email','SPC WhatsApp group')
   or proposed is null or length(proposed) not between 1 and 254 or proposed ~ '[[:cntrl:]]'
   or (p_field='Name' and length(proposed)>120) then raise exception 'Invalid input' using errcode='22023'; end if;
 if p_field='Office' then
   select name into proposed from eco_private.offices where name=proposed;
   if not found then raise exception 'Invalid office' using errcode='22023';end if;
 elsif p_field='Email' then
   proposed:=lower(proposed);
   if proposed !~ '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[^@[:space:]<>]+$' then raise exception 'Invalid email' using errcode='22023';end if;
 end if;
 select * into r from eco_private.profile_requests where id=p_id;
 if found then
   if (r.user_id,r.field,r.new_value) is distinct from (actor.id,p_field,proposed) then raise exception 'Request conflict' using errcode='PT409';end if;
   return eco_private.present_profile_request(r);
 end if;
 prior:=eco_private.profile_value(actor,p_field);
 if prior is null or lower(prior)=lower(proposed) then raise exception 'Invalid input' using errcode='22023'; end if;
 if exists(select 1 from eco_private.profile_requests where user_id=actor.id and field=p_field and status='pending')
   then raise exception 'Request pending' using errcode='PT409';end if;
 insert into eco_private.profile_requests(id,user_id,field,old_value,new_value)
 values(p_id,actor.id,p_field,prior,proposed) returning * into r;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
 values(actor.id,actor.display_name,r.id,'profile-change-requested',jsonb_build_object('field',r.field));
 return eco_private.present_profile_request(r);
end;$$;

create function eco_private.finish_profile_review(r eco_private.profile_requests,actor eco_private.users,outcome text) returns jsonb
language plpgsql set search_path='' as $$
begin
 update eco_private.profile_requests set status=outcome,reviewed_at=now(),reviewed_by=actor.id,
  email_actor=null,email_session=null,email_until=null where id=r.id returning * into r;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
 values(actor.id,actor.display_name,r.id,'profile-change-'||outcome,jsonb_build_object('field',r.field,'status',outcome));
 return eco_private.present_profile_request(r);
end;$$;

-- Supabase Auth owns sign-in email. Only its admin API writes that identity.
-- Recheck the short-lived review in the same transaction as the email update.
create function eco_private.complete_reviewed_email() returns trigger
language plpgsql security definer set search_path='' as $$
declare r eco_private.profile_requests; actor eco_private.users;
begin
 if new.raw_app_meta_data->>'eco_email_review' is null or
    new.raw_app_meta_data->>'eco_email_review' is not distinct from old.raw_app_meta_data->>'eco_email_review' then return new; end if;
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 select * into strict r from eco_private.profile_requests
 where id=(new.raw_app_meta_data->>'eco_email_review')::uuid and user_id=new.id and status='pending' and field='Email'
   and lower(old.email)=lower(old_value) and new.email=new_value and new.email_confirmed_at is not null
   and email_until>clock_timestamp() for update;
 actor:=eco_private.require_admin_session(r.email_actor,r.email_session);
 perform eco_private.assert_preview_writable(actor.id,r.email_session);
 update eco_private.users set email=r.new_value,revision=revision+1,updated_at=now()
 where id=r.user_id and email=r.old_value and is_active and activated_at is not null and deleted_at is null and access_hold_request is null;
 if not found then raise exception 'Stale request' using errcode='PT409'; end if;
 perform eco_private.finish_profile_review(r,actor,'approved');
 return new;
end;$$;
create trigger eco_reviewed_email after update of email,raw_app_meta_data on auth.users
 for each row execute function eco_private.complete_reviewed_email();

create function public.eco_review_profile_change(p_id uuid,p_decision text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; member eco_private.users; r eco_private.profile_requests; outcome text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1857,2026);
 actor:=eco_private.require_admin();
 perform eco_private.assert_preview_writable(actor.id,(auth.jwt()->>'session_id')::uuid);
 if p_id is null or p_decision is null or p_decision not in ('approve','decline') then raise exception 'Invalid review' using errcode='22023'; end if;
 select * into r from eco_private.profile_requests where id=p_id for update;
 if not found then raise exception 'Unknown request' using errcode='22023'; end if;
 if r.field='WhatsApp phone' then return eco_private.review_phone_change(p_id,p_decision); end if;
 outcome:=case when p_decision='approve' then 'approved' else 'declined' end;
 if r.status<>'pending' then
  if r.status<>outcome or r.reviewed_by<>actor.id then raise exception 'Request changed' using errcode='PT409'; end if;
  return eco_private.present_profile_request(r);
 end if;
 select * into member from eco_private.users where id=r.user_id for update;
 if outcome='approved' then
   if not member.is_active or member.deleted_at is not null or member.activated_at is null or member.access_hold_request is not null
      or eco_private.profile_value(member,r.field) is distinct from r.old_value then
     return eco_private.finish_profile_review(r,actor,'superseded');
   end if;
   if r.new_value ~ '[[:cntrl:]]' or length(trim(r.new_value)) not between 1 and 254 then raise exception 'Invalid value' using errcode='22023';end if;
   if r.field='Name' then
     if length(r.new_value)>120 then raise exception 'Invalid name' using errcode='22023';end if;
     update eco_private.users set display_name=r.new_value,revision=revision+1,updated_at=now() where id=member.id;
   elsif r.field='Office' then
     update eco_private.users set office_id=o.id,revision=revision+1,updated_at=now()
     from eco_private.offices o where eco_private.users.id=member.id and o.name=r.new_value;
     if not found then raise exception 'Unknown office' using errcode='22023';end if;
   elsif r.field='SPC WhatsApp group' then
     if exists(select 1 from eco_private.whatsapp_routes where centre='singapore' and owner_id<>member.id and lower(group_name)=lower(r.new_value))
       then raise exception 'Group already assigned' using errcode='23505';end if;
     update eco_private.whatsapp_routes set group_name=r.new_value,enabled_at=case when enabled_at is not null then now() end
     where centre='singapore' and owner_id=member.id and group_name=r.old_value;
     if not found then raise exception 'Route changed' using errcode='PT409'; end if;
   elsif r.field='Email' then
     if r.new_value !~ '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[^@[:space:]<>]+$'
       or exists(select 1 from auth.users where lower(email)=lower(r.new_value))
       then raise exception 'Invalid email' using errcode='22023';end if;
     update eco_private.profile_requests set email_actor=actor.id,email_session=(auth.jwt()->>'session_id')::uuid,
       email_until=now()+interval '60 seconds' where id=r.id;
     return eco_private.present_profile_request(r)||jsonb_build_object('emailApproval',true);
   end if;
 end if;
 return eco_private.finish_profile_review(r,actor,outcome);
end;$$;

-- Use only the independently verified owner administrator and the current
-- account email. No browser-supplied address or arbitrary message is accepted.
create function public.eco_claim_profile_mail() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job jsonb;
begin
 update eco_private.profile_requests set mail_state='unconfirmed'
  where mail_state='sending' and mail_after<now()-interval '10 minutes';
 with candidate as (
  select r.id,u.display_name,a.email from eco_private.profile_requests r
  join eco_private.users u on u.id=r.user_id join auth.users au on au.id=u.id
  cross join eco_private.owner_capabilities o join eco_private.users a on a.id=o.owner_id
  join auth.users aa on aa.id=a.id and lower(aa.email)=lower(a.email) and aa.email_confirmed_at is not null
  where r.status='pending' and r.mail_state='pending' and r.mail_after<=now()
    and a.is_admin and a.is_active and a.deleted_at is null and a.activated_at is not null and a.access_hold_request is null
    and u.is_active and u.deleted_at is null and u.activated_at is not null and u.access_hold_request is null
    and not(coalesce(au.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
    and not(coalesce(aa.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
  order by r.mail_after,r.id limit 1 for update of r skip locked
 )
 update eco_private.profile_requests r set mail_state='sending',mail_claim=gen_random_uuid(),mail_after=now(),mail_attempts=mail_attempts+1
 from candidate c where c.id=r.id
 returning jsonb_build_object('kind','profile','id',r.id,'claim',r.mail_claim,'recipient',c.email,'member',c.display_name,
    'field',r.field,'before',r.old_value,'after',r.new_value) into job;
 return job;
end;$$;
create function public.eco_finish_profile_mail(p_id uuid,p_claim uuid,p_outcome text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_outcome is null or p_outcome not in ('accepted','unconfirmed','retry','failed') then raise exception 'Invalid result' using errcode='22023';end if;
 update eco_private.profile_requests set mail_state=case when p_outcome<>'retry' then p_outcome
    when mail_attempts<5 then 'pending' else 'failed' end,mail_claim=null,mail_after=now()+interval '1 minute'
 where id=p_id and mail_claim=p_claim and mail_state='sending';
 return found;
end;$$;
revoke all on function eco_private.profile_value(eco_private.users,text),eco_private.present_profile_request(eco_private.profile_requests),
 eco_private.sync_phone_request(),eco_private.finish_profile_review(eco_private.profile_requests,eco_private.users,text),
 eco_private.complete_reviewed_email(),public.eco_list_profile_requests(),public.eco_request_profile_change(uuid,text,text),
 public.eco_review_profile_change(uuid,text),public.eco_claim_profile_mail(),public.eco_finish_profile_mail(uuid,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.eco_list_profile_requests(),public.eco_request_profile_change(uuid,text,text),
 public.eco_review_profile_change(uuid,text) to authenticated;
grant execute on function public.eco_claim_profile_mail(),public.eco_finish_profile_mail(uuid,uuid,text) to service_role;
create or replace function eco_private.create_feedback(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; prior jsonb; item eco_private.feedback; result jsonb;
begin
 actor:=eco_private.admin_writable_member();
 perform eco_private.admin_check_keys(p_input,array['requestId','title','description','category','pagePath']);
 perform eco_private.admin_check_text(p_input,'title',1,160); perform eco_private.admin_check_text(p_input,'description',1,6000);
 if p_input->>'category' is null or p_input->>'category' not in ('issue','idea','data') then raise exception 'Invalid input' using errcode='22023'; end if;
 if p_input ? 'pagePath' then
   perform eco_private.admin_check_text(p_input,'pagePath',0,200);
   if p_input->>'pagePath'<>'' and ((p_input->>'pagePath') !~ '^/($|[^/])' or (p_input->>'pagePath') ~ '[?#[:space:]\\]') then raise exception 'Invalid page path' using errcode='22023'; end if;
 end if;
 prior:=eco_private.admin_request(actor.id,p_input,'feedback-create'); if prior is not null then return prior; end if;
 if (select count(*) from eco_private.feedback where submitter_id=actor.id and created_at>now()-interval '1 minute')>=10 then raise exception 'Rate limit' using errcode='PT429'; end if;
 insert into eco_private.feedback(submitter_id,submitter_name,office_name,title,description,category,page_path)
 values(actor.id,actor.display_name,coalesce((select name from eco_private.offices where id=actor.office_id),''),trim(p_input->>'title'),trim(p_input->>'description'),p_input->>'category',coalesce(p_input->>'pagePath','')) returning * into item;
   -- Reopening the same normalized suggestion can create an issue, but never another contribution credit.
   insert into eco_private.feedback_contributions(user_id,feedback_id,content_fingerprint)
   values(actor.id,item.id,encode(sha256(convert_to(jsonb_build_array(
     lower(regexp_replace(trim(normalize(item.title,NFKC)),'[[:space:]]+',' ','g')),
     lower(regexp_replace(trim(normalize(item.description,NFKC)),'[[:space:]]+',' ','g'))
   )::text,'UTF8')),'hex')) on conflict(user_id,content_fingerprint) do nothing;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details) values(actor.id,actor.display_name,item.id,'feedback-created',jsonb_build_object('category',item.category));
 result:=eco_private.present_feedback(item); return eco_private.admin_finish(actor.id,p_input,result);
end;$$;


update eco_private.platform_versions set migration_head='20261217113000' where component='administration';
