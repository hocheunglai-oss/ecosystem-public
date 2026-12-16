-- Keep the submission, audit and contribution history while retiring an item from both queues.
alter table eco_private.feedback
  add column deleted_at timestamptz,
  drop constraint feedback_category_check,
  add constraint feedback_category_check check (category in ('issue','idea','data','profile-change'));

create or replace function eco_private.create_feedback(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; prior jsonb; item eco_private.feedback; result jsonb;
begin
 actor:=eco_private.admin_writable_member();
 perform eco_private.admin_check_keys(p_input,array['requestId','title','description','category','pagePath']);
 perform eco_private.admin_check_text(p_input,'title',1,160); perform eco_private.admin_check_text(p_input,'description',1,6000);
 if p_input->>'category' is null or p_input->>'category' not in ('issue','idea','data','profile-change') then raise exception 'Invalid input' using errcode='22023'; end if;
 if p_input ? 'pagePath' then
   perform eco_private.admin_check_text(p_input,'pagePath',0,200);
   if p_input->>'pagePath'<>'' and ((p_input->>'pagePath') !~ '^/($|[^/])' or (p_input->>'pagePath') ~ '[?#[:space:]\\]') then raise exception 'Invalid page path' using errcode='22023'; end if;
 end if;
 if p_input->>'category'='profile-change' and (
   p_input->>'pagePath' is distinct from '/settings' or
   p_input->>'title' not in ('Request change · Name','Request change · Email','Request change · Office','Request change · SPC WhatsApp group')
 ) then raise exception 'Invalid input' using errcode='22023'; end if;
 prior:=eco_private.admin_request(actor.id,p_input,'feedback-create'); if prior is not null then return prior; end if;
 if (select count(*) from eco_private.feedback where submitter_id=actor.id and created_at>now()-interval '1 minute')>=10 then raise exception 'Rate limit' using errcode='PT429'; end if;
 insert into eco_private.feedback(submitter_id,submitter_name,office_name,title,description,category,page_path)
 values(actor.id,actor.display_name,coalesce((select name from eco_private.offices where id=actor.office_id),''),trim(p_input->>'title'),trim(p_input->>'description'),p_input->>'category',coalesce(p_input->>'pagePath','')) returning * into item;
 -- A profile request is a private review item. It changes neither access nor contribution totals.
 if item.category <> 'profile-change' then
   -- Reopening the same normalized suggestion can create an issue, but never another contribution credit.
   insert into eco_private.feedback_contributions(user_id,feedback_id,content_fingerprint)
   values(actor.id,item.id,encode(sha256(convert_to(jsonb_build_array(
     lower(regexp_replace(trim(normalize(item.title,NFKC)),'[[:space:]]+',' ','g')),
     lower(regexp_replace(trim(normalize(item.description,NFKC)),'[[:space:]]+',' ','g'))
   )::text,'UTF8')),'hex')) on conflict(user_id,content_fingerprint) do nothing;
 end if;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details) values(actor.id,actor.display_name,item.id,'feedback-created',jsonb_build_object('category',item.category));
 result:=eco_private.present_feedback(item); return eco_private.admin_finish(actor.id,p_input,result);
end;$$;

create or replace function eco_private.list_feedback(p_query jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; show_all boolean; records jsonb; n integer; cursor_time timestamptz; cursor_id uuid;
begin
 actor:=eco_private.current_member(); show_all:=eco_private.admin_can_read_all(actor) and coalesce(p_query->>'scope','all')<>'mine';
 perform eco_private.admin_validate_query(p_query,array['new','in-progress','resolved','closed']); n:=(p_query->>'limit')::integer;
 if p_query->>'cursor'<>'' then cursor_time:=split_part(p_query->>'cursor','|',1)::timestamptz; cursor_id:=split_part(p_query->>'cursor','|',2)::uuid; end if;
 select coalesce(jsonb_agg(jsonb_build_object('data',eco_private.present_feedback(f),'cursor',f.created_at::text||'|'||f.id::text) order by f.created_at desc,f.id desc),'[]'::jsonb) into records
 from (select * from eco_private.feedback where deleted_at is null and (show_all or submitter_id=actor.id)
 and (p_query->>'status'='' or status=p_query->>'status')
 and (p_query->>'search'='' or title ilike '%'||(p_query->>'search')||'%' or description ilike '%'||(p_query->>'search')||'%' or submitter_name ilike '%'||(p_query->>'search')||'%')
 and (cursor_time is null or (created_at,id)<(cursor_time,cursor_id)) order by created_at desc,id desc limit n+1) f;
 return eco_private.admin_page(records,n);
end;$$;

create or replace function eco_private.triage_feedback(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; prior jsonb; item eco_private.feedback; previous_status text;
begin
 actor:=eco_private.admin_writable_member(); if not actor.is_admin then raise exception 'Forbidden' using errcode='42501'; end if;
 perform eco_private.admin_check_keys(p_input,array['requestId','id','expectedRevision','status','priority','assigneeId','resolution']);
 if jsonb_typeof(p_input->'expectedRevision') is distinct from 'number' or (p_input->>'expectedRevision') !~ '^[1-9][0-9]*$'
 or p_input->>'status' is null or p_input->>'status' not in ('new','in-progress','resolved','closed')
 or p_input->>'priority' is null or p_input->>'priority' not in ('low','normal','high') then raise exception 'Invalid input' using errcode='22023'; end if;
 perform eco_private.admin_check_text(p_input,'resolution',0,2000);
 if p_input->>'status' in ('resolved','closed') and length(trim(p_input->>'resolution'))=0 then raise exception 'Resolution required' using errcode='22023'; end if;
 if jsonb_typeof(p_input->'assigneeId') not in ('null','string') or not(p_input ? 'assigneeId') then raise exception 'Invalid assignee' using errcode='22023'; end if;
 if p_input->>'assigneeId' is not null and not exists(select 1 from eco_private.users where id=(p_input->>'assigneeId')::uuid and is_admin and is_active and activated_at is not null and deleted_at is null) then raise exception 'Invalid assignee' using errcode='22023'; end if;
 prior:=eco_private.admin_request(actor.id,p_input,'feedback-triage'); if prior is not null then return prior; end if;
 select * into item from eco_private.feedback where id=(p_input->>'id')::uuid and deleted_at is null for update; if not found then raise exception 'Unknown feedback' using errcode='22023'; end if;
 if item.revision<>(p_input->>'expectedRevision')::integer then raise exception 'Revision conflict' using errcode='PT409'; end if;
 previous_status:=item.status;
 update eco_private.feedback set status=p_input->>'status',priority=p_input->>'priority',assignee_id=(p_input->>'assigneeId')::uuid,resolution=trim(p_input->>'resolution'),revision=revision+1,updated_at=now() where id=item.id returning * into item;
 insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details) values(actor.id,actor.display_name,item.id,'feedback-triaged',jsonb_build_object('previousStatus',previous_status,'status',item.status,'priority',item.priority,'assigneeId',item.assignee_id));
 return eco_private.admin_finish(actor.id,p_input,eco_private.present_feedback(item));
end;$$;

create function eco_private.delete_feedback(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor eco_private.users;
  prior jsonb;
  item eco_private.feedback;
begin
  actor := eco_private.admin_writable_member();
  if not actor.is_admin then raise exception 'Forbidden' using errcode='42501'; end if;
  perform eco_private.admin_check_keys(p_input,array['requestId','id','expectedRevision']);
  if jsonb_typeof(p_input->'expectedRevision') is distinct from 'number'
     or (p_input->>'expectedRevision') !~ '^[1-9][0-9]*$'
  then raise exception 'Invalid input' using errcode='22023'; end if;
  prior := eco_private.admin_request(actor.id,p_input,'feedback-delete');
  if prior is not null then return prior; end if;
  update eco_private.feedback set deleted_at=now(), updated_at=now(), revision=revision+1
    where id=(p_input->>'id')::uuid and deleted_at is null
      and revision=(p_input->>'expectedRevision')::integer returning * into item;
  if not found then raise exception 'Revision conflict' using errcode='PT409'; end if;
  insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
    values(actor.id,actor.display_name,item.id,'feedback-deleted',jsonb_build_object('status',item.status,'revision',item.revision));
  return eco_private.admin_finish(actor.id,p_input,jsonb_build_object('id',item.id));
end;$$;

create function public.eco_delete_feedback(p_input jsonb) returns jsonb
language sql set search_path='' as $$select eco_private.delete_feedback(p_input);$$;
revoke all on function eco_private.delete_feedback(jsonb),public.eco_delete_feedback(jsonb) from public,anon,authenticated,service_role;
grant execute on function eco_private.delete_feedback(jsonb),public.eco_delete_feedback(jsonb) to authenticated;

update eco_private.platform_versions set migration_head='20261216045959' where component='administration';
