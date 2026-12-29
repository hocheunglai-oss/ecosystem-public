-- Only the two approved tabs have the ephemeral keys. Keep the latest sealed
-- screen and one in-flight control, never a replay history or session cookies.
create unlogged table eco_private.remote_sessions (
 id uuid primary key default gen_random_uuid(),
 controller uuid not null unique, recipient uuid not null unique,
 controller_session uuid not null, recipient_session uuid,
 controller_tab uuid not null, recipient_tab uuid,
 controller_key text not null, recipient_key text,
 requested timestamptz not null default now(),
 controller_seen timestamptz not null default now(), recipient_seen timestamptz,
 frame text, frame_no bigint not null default 0,
 command text, command_no bigint not null default 0,
 check (controller <> recipient)
);
alter table eco_private.remote_sessions enable row level security;
revoke all on eco_private.remote_sessions from public,anon,authenticated,service_role;

-- Piggyback invitations on ECO's existing session refresh. The invitation
-- proves neither consent nor access to any screen or commands.
create or replace function eco_private.current_user_json() returns jsonb
language plpgsql security definer set search_path='' as $$
declare m eco_private.users; state jsonb; invitation jsonb;
begin
 m:=eco_private.current_member();
 state:=eco_private.setup_state(m);
 select jsonb_build_object('remoteInvitation',jsonb_build_object('id',r.id,'name',u.display_name))
 into invitation from eco_private.remote_sessions r join eco_private.users u on u.id=r.controller
 where r.recipient=m.id and r.recipient_session is null and u.is_admin and u.is_active
 and r.requested>now()-interval '2 minutes' and r.controller_seen>now()-interval '45 seconds';
 return eco_private.present_user(m)||jsonb_build_object('capabilities',eco_private.member_owner_capabilities(m))
  ||case when (state->>'started')::boolean and not (state->>'complete')::boolean
    then jsonb_build_object('setup',state) else coalesce(invitation,'{}'::jsonb) end;
end;$$;

create function eco_private.remote_assistance(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 m eco_private.users; r eco_private.remote_sessions; peer eco_private.users;
 sid uuid:=(auth.jwt()->>'session_id')::uuid;
 tab uuid:=(p_input->>'tab')::uuid; op text:=p_input->>'op';
 pub text:=p_input->>'key'; payload text:=p_input->>'payload';
 seen bigint:=coalesce((p_input->>'seen')::bigint,0);
 kind text:=p_input->>'kind'; controlling boolean; event text;
 ended constant jsonb:='{"state":"ended"}';
begin
 m:=eco_private.current_member();
 if coalesce(eco_private.setup_state(m) @> '{"started":true,"complete":false}',false)
 then raise exception 'Denied' using errcode='42501'; end if;
 if tab is null or op is null or op not in ('request','approve','end','sync')
   or (op in ('request','approve') and (pub is null or pub !~ '^[A-Za-z0-9+/]{87}=$'))
 then raise exception 'Invalid request' using errcode='22023'; end if;

 if op='request' then
  if not m.is_admin then raise exception 'Denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(1857,20261229);
  select * into peer from eco_private.users where id=(p_input->>'target')::uuid and id<>m.id
    and is_active and activated_at is not null and deleted_at is null and access_hold_request is null;
  if not found then raise exception 'Denied' using errcode='42501'; end if;
  -- Connection liveness only. A connected pair can stay idle indefinitely.
  delete from eco_private.remote_sessions where controller_seen<now()-interval '45 seconds'
   or recipient_seen<now()-interval '45 seconds'
   or (recipient_session is null and requested<now()-interval '2 minutes');
  if exists(select from eco_private.remote_sessions where controller in (m.id,peer.id) or recipient in (m.id,peer.id))
  then raise exception 'Busy' using errcode='PT409'; end if;
  insert into eco_private.remote_sessions(controller,recipient,controller_session,controller_tab,controller_key)
   values(m.id,peer.id,sid,tab,pub) returning * into r;
  insert into eco_private.access_audit(actor_id,target_id,action,after_access)
   values(m.id,peer.id,'remote-request',jsonb_build_object('connection',r.id));
  return jsonb_build_object('id',r.id,'state','waiting');
 end if;

 select * into r from eco_private.remote_sessions
  where id=(p_input->>'id')::uuid and m.id in (controller,recipient) for update;
 if not found then return ended; end if;
 controlling:=m.id=r.controller;
 if (controlling and (r.controller_session<>sid or r.controller_tab<>tab))
  or (not controlling and r.recipient_session is not null and (r.recipient_session<>sid or r.recipient_tab<>tab))
 then raise exception 'Denied' using errcode='42501'; end if;
 select * into peer from eco_private.users where id=case when controlling then r.recipient else r.controller end
  and is_active and activated_at is not null and deleted_at is null and access_hold_request is null;
 if not found or not (case when controlling then m.is_admin else peer.is_admin end)
  or r.controller_seen<now()-interval '45 seconds' or r.recipient_seen<now()-interval '45 seconds'
  or (r.recipient_session is null and r.requested<now()-interval '2 minutes')
  or coalesce(eco_private.setup_state(peer) @> '{"started":true,"complete":false}',false)
 then event:='remote-expired';
 else
  begin
   perform eco_private.assert_active_session(r.controller,r.controller_session);
   if r.recipient_session is not null then
    perform eco_private.assert_active_session(r.recipient,r.recipient_session);
   end if;
  exception when sqlstate '28000' then event:='remote-expired'; end;
 end if;
 if event is not null or op='end' then
  delete from eco_private.remote_sessions where id=r.id;
  event:=coalesce(event,case when r.recipient_session is not null then 'remote-end'
    when controlling then 'remote-cancel' else 'remote-decline' end);
  insert into eco_private.access_audit(actor_id,target_id,action,after_access)
   values(m.id,case when controlling then r.recipient else r.controller end,event,jsonb_build_object('connection',r.id));
  return ended;
 end if;
 if op='approve' then
  if controlling or r.recipient_session is not null then raise exception 'Denied' using errcode='42501'; end if;
  update eco_private.remote_sessions set recipient_session=sid,recipient_tab=tab,recipient_key=pub,recipient_seen=now() where id=r.id;
  insert into eco_private.access_audit(actor_id,target_id,action,after_access)
   values(m.id,r.controller,'remote-approve',jsonb_build_object('connection',r.id));
  return jsonb_build_object('state','connected','key',r.controller_key);
 end if;
 if r.recipient_session is null then
  if not controlling or payload is not null then raise exception 'Denied' using errcode='42501'; end if;
  update eco_private.remote_sessions set controller_seen=now() where id=r.id;
  return jsonb_build_object('state','waiting');
 end if;
 if seen < 0 or (payload is not null and (length(payload) not between 40 and 500000 or payload !~ '^[a-zA-Z0-9+/]+=*$'))
 then raise exception 'Invalid packet' using errcode='22023'; end if;
 if controlling then
  if payload is not null then
   if r.frame_no=0 or r.command is not null or length(payload)>32000 or kind is null
     or kind not in ('click','double','edit','scroll','key','focus')
   then raise exception 'Invalid control' using errcode='22023'; end if;
   insert into eco_private.access_audit(actor_id,target_id,action,after_access)
    values(m.id,r.recipient,'remote-'||kind,jsonb_build_object('connection',r.id,'sequence',r.command_no+1));
  end if;
  update eco_private.remote_sessions set controller_seen=now(),
   command=coalesce(payload,command),command_no=command_no+(payload is not null)::int where id=r.id;
  return jsonb_build_object('state','connected','key',r.recipient_key,'sequence',r.frame_no,
   'busy',r.command is not null or payload is not null,'payload',case when r.frame_no>seen then r.frame end);
 end if;
 if seen>r.command_no or kind is not null then raise exception 'Invalid receipt' using errcode='22023'; end if;
 update eco_private.remote_sessions set recipient_seen=now(),
   frame=coalesce(payload,frame),frame_no=frame_no+(payload is not null)::int,
   command=case when seen<command_no then command end where id=r.id;
 return jsonb_build_object('state','connected','sequence',r.command_no,
   'payload',case when r.command_no>seen then r.command end);
end;$$;

create function public.eco_remote_assistance(p_input jsonb) returns jsonb
language sql security invoker set search_path='' as $$select eco_private.remote_assistance(p_input);$$;
revoke all on function eco_private.remote_assistance(jsonb),public.eco_remote_assistance(jsonb) from public,anon,authenticated,service_role;
grant execute on function eco_private.remote_assistance(jsonb),public.eco_remote_assistance(jsonb) to authenticated;
update eco_private.platform_versions set migration_head='20261229100235' where component='administration';
