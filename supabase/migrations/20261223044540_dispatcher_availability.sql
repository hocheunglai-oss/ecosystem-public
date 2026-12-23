-- A successful claim poll proves WhatsApp is ready. A paused or silent
-- device must never pick up work that a trader already saw as failed.
alter table eco_private.whatsapp_dispatchers add column paused boolean not null default false;
alter table eco_private.dispatch_alerts
 add column automatic boolean not null default false,
 add column whatsapp_state text check(whatsapp_state in ('pending','sending','accepted','failed','unconfirmed'));
-- Do not send WhatsApp for notices created before this release.
alter table eco_private.dispatch_alerts alter column whatsapp_state set default 'pending';
alter table eco_private.whatsapp_deliveries
 add column outage text check(outage in ('paused','offline')),
 add column outage_alert uuid;
create index dispatch_recent_outages on eco_private.dispatch_alerts(created_at desc) where automatic;

create function eco_private.dispatch_outage() returns text language sql stable set search_path='' as $$
 select coalesce((select case when d.paused then 'paused'
    when d.last_seen_at>statement_timestamp()-interval '15 seconds' or exists(
      select from eco_private.whatsapp_deliveries j where j.centre=d.centre and
      j.status in ('claimed','sending') and j.lease_until>statement_timestamp()) then 'ready'
    else 'offline' end
  from eco_private.whatsapp_dispatchers d where d.centre='singapore'
   and d.issued_at>statement_timestamp()-interval '90 days'),'offline')
$$;

create function eco_private.fail_offline_dispatch() returns trigger language plpgsql
security definer set search_path='' as $$
declare reason text; incident uuid; item eco_private.commercial_enquiries;
begin
 if new.centre<>'singapore' then return new; end if;
 if new.status='queued' then
   new.outage:=null; new.outage_alert:=null;
   reason:=eco_private.dispatch_outage();
   if reason='ready' then return new; end if;
   new.status:='failed_before_send'; new.claim_token:=null; new.lease_until:=null;
   new.outage:=reason;
 end if;
 if new.status='failed_before_send' and new.outage is not null then
   -- One notification pair per outage window, even for concurrent bulk jobs.
   perform pg_advisory_xact_lock(23044540);
   select id into incident from eco_private.dispatch_alerts
    where automatic and created_at>clock_timestamp()-interval '5 minutes'
    order by created_at desc limit 1;
   if incident is null then
     select * into strict item from eco_private.commercial_enquiries where id=new.enquiry_id;
     insert into eco_private.dispatch_alerts(enquiry_id,revision,actor_id,automatic)
     values(item.id,item.revision+case when tg_op='UPDATE' and old.status<>'queued' and new.attempts=0 then 1 else 0 end,item.owner_id,true)
     on conflict(enquiry_id,revision) do update set automatic=true returning id into incident;
   end if;
   new.outage_alert:=incident;
 end if;
 return new;
end;$$;
-- Run after protect_bundle so a per-item retry detaches from the old batch.
create trigger zz_dispatch_availability before insert or update of status on eco_private.whatsapp_deliveries
 for each row execute function eco_private.fail_offline_dispatch();
revoke all on function eco_private.dispatch_outage(), eco_private.fail_offline_dispatch()
 from public,anon,authenticated,service_role;

create or replace function eco_private.expire_dispatch() returns void language plpgsql set search_path='' as $$
declare stamp timestamptz:=clock_timestamp(); reason text;
begin
 if not exists(select from eco_private.whatsapp_deliveries where centre='singapore' and
   (status='queued' or (status in ('claimed','sending') and lease_until<=stamp))) then return; end if;
 perform 1 from eco_private.whatsapp_dispatchers where centre='singapore' for update;
 update eco_private.whatsapp_deliveries set
   status=case when status='sending' then 'manual_review' else 'failed_before_send' end,
   claim_token=null,lease_until=null,updated_at=stamp,
   outage=case when status='claimed' then 'offline' end
 where centre='singapore' and status in ('claimed','sending') and lease_until<=stamp;
 reason:=eco_private.dispatch_outage();
 if reason='ready' then return; end if;
 update eco_private.whatsapp_deliveries set status='failed_before_send',outage=reason,
    lease_until=null,claim_token=null,updated_at=stamp
 where centre='singapore' and status='queued';
end;$$;

-- Keep offline batches individually recoverable. If availability changed mid-batch,
-- stop the whole batch instead of sending an incomplete group.
create function eco_private.finish_dispatch_bundle(bundle uuid) returns void language plpgsql set search_path='' as $$
declare reason text;
begin
 select outage into reason from eco_private.whatsapp_deliveries where bundle_id=bundle and outage is not null limit 1;
 if found then
  update eco_private.whatsapp_deliveries set status='failed_before_send',outage=reason where bundle_id=bundle;
 end if;
end;$$;
revoke all on function eco_private.finish_dispatch_bundle(uuid) from public,anon,authenticated,service_role;

-- Patch the released procedures in place. Fail closed if a dependency changes.
do $migration$
declare patch record; definition text;
begin
 for patch in select * from (values
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$'heartbeat','claim','reserve'$a$, $b$'pause','heartbeat','claim','reserve'$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$    perform eco_private.expire_dispatch();$a$, ''),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$if p_action in ('heartbeat','claim') then
    if device.last_seen_at is null or device.last_seen_at<stamp-interval '1 minute' then
      update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre;
    end if;$a$,
 $b$if p_action='pause' then
    update eco_private.whatsapp_dispatchers set paused=true where centre=device.centre;
    perform eco_private.expire_dispatch();
    return '{"accepted":true}'::jsonb;
  end if;
  if p_action in ('heartbeat','claim') then
    if device.paused and p_action='claim' then return '{"job":null}'::jsonb; end if;
    -- Expire old work BEFORE accepting a reconnect as evidence of readiness.
    perform eco_private.expire_dispatch();
    update eco_private.whatsapp_dispatchers set last_seen_at=stamp,paused=false where centre=device.centre;$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$job.attempts<3$a$, $b$job.attempts<2$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$case when j.attempts=1 then interval '5 seconds' else interval '15 seconds' end$a$,$b$interval '5 seconds'$b$),
 ('public.eco_write_email_batch(jsonb)', $a$result#>>'{item,queue,delivery}' is distinct from 'queued'$a$,
 $b$coalesce(result#>>'{item,queue,delivery}','') not in ('queued','failed_before_send')$b$),
 ('public.eco_sent_email_batch(jsonb)', $a$and d.status='queued' and d.bundle_id is null$a$,
 $b$and (d.status='queued' or (d.status='failed_before_send' and d.outage is not null)) and d.bundle_id is null$b$),
 ('public.eco_write_email_batch(jsonb)', $a$raise exception 'WhatsApp route changed' using errcode='PT409';
  end if;$a$,
 $b$raise exception 'WhatsApp route changed' using errcode='PT409';
  end if;
  perform eco_private.finish_dispatch_bundle(bundle);$b$),
 ('public.eco_sent_email_batch(jsonb)', $a$raise exception 'Review the current batch again' using errcode='PT409';
    end if;
  end if;
  result:=$a$,$b$raise exception 'Review the current batch again' using errcode='PT409';
    end if;
    perform eco_private.finish_dispatch_bundle(bundle);
  end if;
  result:=$b$),
 ('eco_private.commercial_summary(eco_private.commercial_enquiries)', $a$'userRetries',d.user_retries)$a$,
 $b$'userRetries',d.user_retries) || case when d.status in ('failed_before_send','manual_review') then
   jsonb_strip_nulls(jsonb_build_object('outage',d.outage,'alert',(
     select jsonb_build_object('email',a.mail_state,'whatsapp',a.whatsapp_state,'automatic',a.automatic)
       from eco_private.dispatch_alerts a where a.id=d.outage_alert or
       (d.outage_alert is null and a.enquiry_id=d.enquiry_id and a.revision=r.revision) limit 1
   ))) else '{}'::jsonb end$b$),
 ('public.eco_report_dispatch(uuid,integer)', $a$and (d.attempts>=2 or d.user_retries>0)$a$,
 $b$and d.outage_alert is null and (d.attempts>=2 or d.user_retries>0)$b$),
 ('public.eco_report_dispatch(uuid,integer)', $a$return jsonb_build_object('state',state,'phone',contact);$a$,
 $b$return jsonb_build_object('state',state,'phone',contact,'whatsapp',
   (select whatsapp_state from eco_private.dispatch_alerts where enquiry_id=p_id and revision=p_revision));$b$),
 ('public.eco_claim_dispatch_mail()', $a$select r.id,e.reference_number,u.display_name,a.email$a$,
 $b$select r.id,e.reference_number,u.display_name,a.email,r.automatic,
   case when r.whatsapp_state='pending' and a.phone ~ '^\+[1-9][0-9]{7,14}$' then a.phone end as phone$b$),
 ('public.eco_claim_dispatch_mail()', $a$set mail_state='sending',mail_claim=$a$,
 $b$set mail_state='sending',whatsapp_state=case when c.phone is not null then 'sending'
   when r.whatsapp_state='pending' then 'failed' else r.whatsapp_state end,mail_claim=$b$),
 ('public.eco_claim_dispatch_mail()', $a$'recipient',c.email,$a$,
 $b$'recipient',c.email,'phone',coalesce(c.phone,''),'automatic',c.automatic,$b$),
 ('public.eco_claim_dispatch_mail()', $a$set mail_state='unconfirmed'$a$,
 $b$set mail_state='unconfirmed',whatsapp_state=case when whatsapp_state='sending' then 'unconfirmed' else whatsapp_state end$b$)
 ) as changes(signature,original,replacement)
 loop
  definition:=pg_get_functiondef(patch.signature::regprocedure);
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected definition for % at %',patch.signature,patch.original;
  end if;
  execute replace(definition,patch.original,patch.replacement);
 end loop;
end;$migration$;

-- Store both receipts atomically. An email retry never repeats a WhatsApp POST.
create function public.eco_finish_dispatch_alert(p_id uuid,p_claim uuid,p_outcome text,p_whatsapp text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_whatsapp is null or p_whatsapp not in ('accepted','failed','unconfirmed') then
   raise exception 'Invalid outcome' using errcode='22023';
 end if;
 update eco_private.dispatch_alerts set whatsapp_state=p_whatsapp
  where id=p_id and mail_claim=p_claim and mail_state='sending' and whatsapp_state='sending';
 if not found then return false;end if;
 return public.eco_finish_dispatch_mail(p_id,p_claim,p_outcome);
end;$$;
revoke all on function public.eco_finish_dispatch_alert(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.eco_finish_dispatch_alert(uuid,uuid,text,text) to service_role;
update eco_private.platform_versions set migration_head='20261223044540'
 where component in ('commercial-enquiries','whatsapp-dispatch','enquiry-inbox');
