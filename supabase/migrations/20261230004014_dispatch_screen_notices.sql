-- One incident per interrupted stream of successful readiness checks. Reporting
-- an obstruction never advances the heartbeat, claims work or touches a delivery.
create table eco_private.dispatch_health_notices (
 id uuid primary key default gen_random_uuid(),
 issued_at timestamptz not null,
 reason text not null check(reason in ('offline','screen','renew14','renew1')),
 last_ready timestamptz not null,
 created_at timestamptz not null default now(),
 mail_state text not null default 'pending' check(mail_state in ('pending','sending','accepted','failed','unconfirmed')),
 whatsapp_state text check(whatsapp_state in ('pending','sending','accepted','failed','unconfirmed')),
 mail_after timestamptz not null default now(),
 mail_claim uuid,
 attempts integer not null default 0
);
alter table eco_private.dispatch_health_notices enable row level security;
revoke all on eco_private.dispatch_health_notices from public,anon,authenticated,service_role;
create unique index dispatch_health_once on eco_private.dispatch_health_notices(issued_at,last_ready)
 where reason in ('offline','screen');
create unique index dispatch_reminder_once on eco_private.dispatch_health_notices(issued_at,reason)
 where reason in ('renew14','renew1');

-- A confirmed obstruction overrides the remainder of the heartbeat grace
-- period. Only the next legitimate readiness poll can clear that report.
create or replace function eco_private.dispatch_outage() returns text language sql stable set search_path='' as $$
 select coalesce((select case when d.paused then 'paused'
    when exists(select from eco_private.dispatch_health_notices n where n.issued_at=d.issued_at
      and n.last_ready=coalesce(d.last_seen_at,d.issued_at) and n.reason='screen') then 'offline'
    when d.last_seen_at>statement_timestamp()-interval '15 seconds' or exists(
      select from eco_private.whatsapp_deliveries j where j.centre=d.centre and
      j.status in ('claimed','sending') and j.lease_until>statement_timestamp()) then 'ready'
    else 'offline' end
  from eco_private.whatsapp_dispatchers d where d.centre='singapore'
   and d.issued_at>statement_timestamp()-interval '90 days'),'offline')
$$;

create function public.eco_dispatch_blocked(p_token_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
declare device eco_private.whatsapp_dispatchers;
begin
 select d.* into device from eco_private.whatsapp_dispatchers d
 join eco_private.users u on u.id=d.owner_id
 join eco_private.whatsapp_routes r on r.centre=d.centre and r.owner_id=d.owner_id
 where d.centre='singapore' and d.token_hash=p_token_hash and d.issued_at>statement_timestamp()-interval '90 days'
   and r.may_connect and u.is_admin and u.is_spc_trader and u.is_active and u.activated_at is not null
   and u.deleted_at is null and u.access_hold_request is null
 for update of d;
 if not found then raise exception 'Dispatcher is not connected' using errcode='28000'; end if;
 if device.paused then return false; end if;
 insert into eco_private.dispatch_health_notices(issued_at,reason,last_ready,whatsapp_state)
 values(device.issued_at,'screen',coalesce(device.last_seen_at,device.issued_at),'pending')
 on conflict do nothing;
 return found;
end;$$;

create function public.eco_claim_dispatch_health(p_screen_only boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare device eco_private.whatsapp_dispatchers; job jsonb; ready_at timestamptz;
begin
 select * into device from eco_private.whatsapp_dispatchers where centre='singapore' for update;
 if not found or device.paused then return null; end if;
 ready_at:=coalesce(device.last_seen_at,device.issued_at);
 if not p_screen_only then
   update eco_private.dispatch_health_notices set mail_state='unconfirmed',mail_claim=null,
     whatsapp_state=case when whatsapp_state='sending' then 'unconfirmed' else whatsapp_state end
    where mail_state='sending' and mail_after<now()-interval '10 minutes';
   -- Give a new connection time to load and exclude in-flight deliveries.
   if ready_at<now()-interval '45 seconds' and eco_private.dispatch_outage()='offline' then
     insert into eco_private.dispatch_health_notices(issued_at,reason,last_ready,whatsapp_state)
     values(device.issued_at,'offline',ready_at,'pending') on conflict do nothing;
   end if;
   if device.issued_at<=now()-interval '76 days' and device.issued_at>now()-interval '90 days' then
     insert into eco_private.dispatch_health_notices(issued_at,reason,last_ready)
     values(device.issued_at,case when device.issued_at<=now()-interval '89 days' then 'renew1' else 'renew14' end,ready_at)
     on conflict do nothing;
   end if;
 end if;

 with candidate as (
   select r.id,a.email,case when r.whatsapp_state='pending' and a.phone ~ '^\+[1-9][0-9]{7,14}$' then a.phone end as phone
   from eco_private.dispatch_health_notices r
   cross join eco_private.owner_capabilities o join eco_private.users a on a.id=o.owner_id
   join auth.users aa on aa.id=a.id and lower(aa.email)=lower(a.email) and aa.email_confirmed_at is not null
   where r.mail_state='pending' and r.mail_after<=now() and r.issued_at=device.issued_at
     and (not p_screen_only or r.reason='screen')
     and (case when r.reason in ('screen','offline') then r.last_ready=ready_at
          when r.reason='renew14' then device.issued_at>now()-interval '89 days'
          else device.issued_at>now()-interval '90 days' end)
     and a.is_admin and a.is_active and a.deleted_at is null and a.activated_at is not null and a.access_hold_request is null
     and not(coalesce(aa.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
   order by (r.reason='screen') desc,r.mail_after,r.id limit 1 for update of r skip locked
 )
 update eco_private.dispatch_health_notices r set mail_state='sending',mail_claim=gen_random_uuid(),
   whatsapp_state=case when c.phone is not null then 'sending' when r.whatsapp_state='pending' then 'failed' else r.whatsapp_state end,
   mail_after=now(),attempts=attempts+1
 from candidate c where c.id=r.id
 returning jsonb_strip_nulls(jsonb_build_object('kind','dispatcher','id',r.id,'claim',r.mail_claim,
   'recipient',c.email,'phone',c.phone,'reason',r.reason)) into job;
 return job;
end;$$;

create function public.eco_finish_dispatch_health(p_id uuid,p_claim uuid,p_outcome text,p_whatsapp text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_outcome is null or p_outcome not in ('accepted','unconfirmed','retry','failed')
   or p_whatsapp not in ('accepted','unconfirmed','failed') then return false; end if;
 update eco_private.dispatch_health_notices set mail_claim=null,mail_after=now()+interval '1 minute',
   whatsapp_state=coalesce(p_whatsapp,whatsapp_state),
   mail_state=case when p_outcome<>'retry' then p_outcome when attempts<5 then 'pending' else 'failed' end
 where id=p_id and mail_state='sending' and mail_claim=p_claim
   and (whatsapp_state is not distinct from 'sending')=(p_whatsapp is not null);
 return found;
end;$$;
revoke all on function public.eco_dispatch_blocked(text),public.eco_claim_dispatch_health(boolean),
 public.eco_finish_dispatch_health(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.eco_dispatch_blocked(text),public.eco_claim_dispatch_health(boolean),
 public.eco_finish_dispatch_health(uuid,uuid,text,text) to service_role;

update eco_private.platform_versions set migration_head='20261230004014' where component='whatsapp-dispatch';
