-- Preserve all existing statuses and historical assignment data. Only future
-- transitions to resolved create delivery work, in the same transaction.
alter table eco_private.feedback
  add column resolution_mail_state text check (resolution_mail_state in ('pending','sending','accepted','failed','unconfirmed')),
  add column resolution_mail_after timestamptz,
  add column resolution_mail_attempts integer not null default 0,
  add column resolution_mail_claim uuid;

create index feedback_resolution_due on eco_private.feedback(resolution_mail_after,id)
  where resolution_mail_state='pending' and deleted_at is null;

create or replace function eco_private.present_feedback(p eco_private.feedback) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',p.id,'submitterId',p.submitter_id,'submitterName',p.submitter_name,'officeName',p.office_name,
 'title',p.title,'description',p.description,'category',p.category,'pagePath',p.page_path,'status',case when p.status='closed' then 'resolved' else p.status end,
 'resolution',p.resolution,'createdAt',p.created_at,'updatedAt',p.updated_at,'revision',p.revision);
$$;

create or replace function eco_private.list_feedback(p_query jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; show_all boolean; records jsonb; n integer; cursor_time timestamptz; cursor_id uuid;
begin
 actor:=eco_private.current_member(); show_all:=eco_private.admin_can_read_all(actor) and coalesce(p_query->>'scope','all')<>'mine';
 perform eco_private.admin_validate_query(p_query,array['new','in-progress','resolved','closed']); n:=(p_query->>'limit')::integer;
 if p_query->>'cursor'<>'' then cursor_time:=split_part(p_query->>'cursor','|',1)::timestamptz; cursor_id:=split_part(p_query->>'cursor','|',2)::uuid; end if;
 select coalesce(jsonb_agg(jsonb_build_object('data',eco_private.present_feedback(f),'cursor',f.created_at::text||'|'||f.id::text) order by f.created_at desc,f.id desc),'[]'::jsonb) into records
 from (select * from eco_private.feedback where deleted_at is null and (show_all or submitter_id=actor.id)
 and (p_query->>'status'='' or status=p_query->>'status'
   or (p_query->>'status' in ('resolved','closed') and status in ('resolved','closed')))
 and (p_query->>'search'='' or title ilike '%'||(p_query->>'search')||'%' or description ilike '%'||(p_query->>'search')||'%' or submitter_name ilike '%'||(p_query->>'search')||'%')
 and (cursor_time is null or (created_at,id)<(cursor_time,cursor_id)) order by created_at desc,id desc limit n+1) f;
 return eco_private.admin_page(records,n);
end;$$;

create or replace function eco_private.triage_feedback(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; prior jsonb; item eco_private.feedback; previous_status text;
begin
 actor:=eco_private.admin_writable_member(); if not actor.is_admin then raise exception 'Forbidden' using errcode='42501'; end if;
 perform eco_private.admin_check_keys(p_input,array['requestId','id','expectedRevision','status','resolution']);
 if jsonb_typeof(p_input->'expectedRevision') is distinct from 'number' or (p_input->>'expectedRevision') !~ '^[1-9][0-9]*$'
 or p_input->>'status' is null or p_input->>'status' not in ('new','in-progress','resolved') then raise exception 'Invalid input' using errcode='22023'; end if;
 perform eco_private.admin_check_text(p_input,'resolution',0,2000);
 if p_input->>'status'='resolved' and (p_input->>'resolution') !~ '[^[:space:]]' then raise exception 'Resolution required' using errcode='22023'; end if;
 prior:=eco_private.admin_request(actor.id,p_input,'feedback-triage'); if prior is not null then return prior; end if;
 select * into item from eco_private.feedback where id=(p_input->>'id')::uuid and deleted_at is null for update; if not found then raise exception 'Unknown feedback' using errcode='22023'; end if;
 if item.revision<>(p_input->>'expectedRevision')::integer then raise exception 'Revision conflict' using errcode='PT409'; end if;
 previous_status:=item.status;
 if previous_status='closed' then previous_status:='resolved'; end if;
 if previous_status=p_input->>'status' and item.resolution=trim(p_input->>'resolution') then
   return eco_private.admin_finish(actor.id,p_input,eco_private.present_feedback(item));
 end if;
 update eco_private.feedback set
   status=p_input->>'status', resolution=trim(p_input->>'resolution'), revision=revision+1, updated_at=now(),
   resolution_mail_state=case
     when p_input->>'status'<>'resolved' then null
     when previous_status<>'resolved' then 'pending'
     else resolution_mail_state end,
   resolution_mail_after=case when previous_status=p_input->>'status' then resolution_mail_after
                              when p_input->>'status'='resolved' then now() end,
   resolution_mail_attempts=case when previous_status=p_input->>'status' then resolution_mail_attempts else 0 end,
   resolution_mail_claim=case when previous_status=p_input->>'status' then resolution_mail_claim end
 where id=item.id returning * into item;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
 values(actor.id,actor.display_name,item.id,'feedback-triaged',jsonb_build_object('previousStatus',previous_status,'status',item.status));
 return eco_private.admin_finish(actor.id,p_input,eco_private.present_feedback(item));
end;$$;

-- A server worker claims one current resolution. Never accept a recipient,
-- sender, message or account from a browser. Exclude cloud verification users.
create function public.eco_claim_feedback_mail() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job jsonb;
begin
 -- Once a send may have started, losing its acknowledgement cannot safely be retried.
 update eco_private.feedback set resolution_mail_state='unconfirmed'
   where resolution_mail_state='sending' and resolution_mail_after<now()-interval '10 minutes';
 with candidate as (
   select f.id,u.email from eco_private.feedback f
   join eco_private.users u on u.id=f.submitter_id
   join auth.users a on a.id=u.id and lower(a.email)=lower(u.email)
   where f.resolution_mail_state='pending' and f.resolution_mail_after<=now()
     and f.status='resolved' and f.deleted_at is null
     and u.is_active and u.activated_at is not null and u.deleted_at is null and u.access_hold_request is null
     and a.email_confirmed_at is not null and not (coalesce(a.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
   order by f.resolution_mail_after,f.id limit 1 for update of f skip locked
 )
 update eco_private.feedback f set resolution_mail_state='sending', resolution_mail_after=now(),
   resolution_mail_claim=gen_random_uuid(), resolution_mail_attempts=resolution_mail_attempts+1
 from candidate c where f.id=c.id
 returning jsonb_build_object('id',f.id,'claim',f.resolution_mail_claim,'recipient',c.email,
   'title',f.title,'resolution',f.resolution) into job;
 return job;
end;$$;

create function public.eco_finish_feedback_mail(p_id uuid,p_claim uuid,p_outcome text,p_retry_seconds integer default 60)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_outcome is null or p_outcome not in ('accepted','retry','failed','unconfirmed') then
   raise exception 'Invalid delivery outcome' using errcode='22023';
 end if;
 update eco_private.feedback set
   resolution_mail_state=case when p_outcome<>'retry' then p_outcome
     when resolution_mail_attempts>=5 then 'failed' else 'pending' end,
   resolution_mail_after=case when p_outcome='retry' and resolution_mail_attempts<5
     then now()+make_interval(secs=>greatest(60,least(86400,p_retry_seconds))) end,
   resolution_mail_claim=null
 where id=p_id and resolution_mail_state='sending' and resolution_mail_claim=p_claim;
 return found;
end;$$;

revoke all on function public.eco_claim_feedback_mail(),public.eco_finish_feedback_mail(uuid,uuid,text,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.eco_claim_feedback_mail(),public.eco_finish_feedback_mail(uuid,uuid,text,integer)
 to service_role;

update eco_private.platform_versions set migration_head='20261216094500' where component='administration';
