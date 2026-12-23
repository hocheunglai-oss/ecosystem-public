-- A claim is an actual worker attempt. A user retry starts a new delivery cycle.
alter table eco_private.whatsapp_deliveries add column user_retries integer not null default 0;
create index whatsapp_owner_attention on eco_private.whatsapp_deliveries(owner_id)
 where status in ('failed_before_send','manual_review');
create index confirmed_delivery_matches on eco_private.commercial_enquiries(owner_id,(reviewed->>'imo'))
 where status='confirmed';

-- Do not depend on the trader keeping Enquiries open. The inbox, mail worker
-- and dispatcher all sweep stalled jobs. The device lock serializes with
-- reservation and pairing. Never fail a message once sending was authorized.
create function eco_private.expire_dispatch() returns void language plpgsql set search_path='' as $$
declare stamp timestamptz:=clock_timestamp();
begin
 if not exists(select from eco_private.whatsapp_deliveries where centre='singapore' and
    ((status='queued' and updated_at<=stamp-interval '30 seconds') or
     (status in ('claimed','sending') and lease_until<=stamp))) then return; end if;
 perform 1 from eco_private.whatsapp_dispatchers where centre='singapore' for update;
 update eco_private.whatsapp_deliveries set
   status=case when status='sending' then 'manual_review' else 'failed_before_send' end,
   claim_token=null,lease_until=null,updated_at=stamp
 where centre='singapore' and status in ('claimed','sending') and lease_until<=stamp;
 -- Healthy bursts may wait behind a long group search or a large batch.
 if exists(select from eco_private.whatsapp_deliveries where centre='singapore' and
   (status in ('claimed','sending') or (status='sent' and updated_at>stamp-interval '30 seconds'))) then return; end if;
 update eco_private.whatsapp_deliveries set status='failed_before_send',lease_until=null,updated_at=stamp
 where centre='singapore' and status='queued' and updated_at<=stamp-interval '30 seconds';
end;$$;

-- A fresh confirmation of a cancelled message gets a stable, distinct
-- WhatsApp body. Never change it on a retry or disable device deduplication.
create function eco_private.reissued_delivery(job eco_private.whatsapp_deliveries) returns text
language sql stable set search_path='' as $$
 select 'ECO-'||lpad(head.reference_number::text,greatest(8,length(head.reference_number::text)),'0')
 from eco_private.commercial_enquiries head
 where head.id=job.enquiry_id and job.event='created' and exists(
   select from eco_private.whatsapp_deliveries part
   join eco_private.commercial_enquiries e on e.id=part.enquiry_id
   -- Only the latest equivalent confirmation can authorize a reissue.
   -- Match the capitalisation and spacing of the outgoing WhatsApp text.
   join lateral (
     select old.disposition,old.updated_at,prior.status from eco_private.commercial_enquiries old
     join eco_private.whatsapp_deliveries prior on prior.enquiry_id=old.id
       and prior.centre=job.centre and prior.group_name=job.group_name
     where old.owner_id=e.owner_id and old.status='confirmed'
       and old.reviewed->>'imo'=e.reviewed->>'imo' and old.confirmed_at<e.confirmed_at
       and upper(regexp_replace(eco_private.board_message(old.reviewed)::text,'[[:space:]]+',' ','g'))
         = upper(regexp_replace(eco_private.board_message(e.reviewed)::text,'[[:space:]]+',' ','g'))
     order by old.confirmed_at desc,old.reference_number desc limit 1
   ) previous on previous.disposition='cancelled' and previous.updated_at<=e.confirmed_at
      and previous.status in ('sent','manual_review')
   where part.enquiry_id=job.enquiry_id or part.bundle_id=job.bundle_id
 );
$$;
revoke all on function eco_private.expire_dispatch(),eco_private.reissued_delivery(eco_private.whatsapp_deliveries)
 from public,anon,authenticated,service_role;

-- Keep the audited session checks, lock order and existing grants intact.
do $migration$
declare patch record; definition text;
begin
 for patch in select * from (values
 ('public.eco_whatsapp_route()', $a$r.may_connect and member.is_admin$a$, $b$r.may_connect and member.is_admin and member.is_spc_trader$b$),
 ('public.eco_connect_whatsapp_dispatcher(text)', $a$if not member.is_admin or$a$, $b$if not member.is_admin or not member.is_spc_trader or$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$and r.may_connect and u.is_admin$a$, $b$and r.may_connect and u.is_admin and u.is_spc_trader$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$    update eco_private.whatsapp_deliveries set
      status=case when status='sending' or attempts>=4 then 'manual_review' else 'queued' end,
      claim_token=null,lease_until=null,updated_at=stamp
      where centre=device.centre and status in ('claimed','sending') and lease_until<=stamp;$a$,
 $b$    perform eco_private.expire_dispatch();$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$'id',job.enquiry_id,'groupName',job.group_name$a$,
 $b$'id',job.enquiry_id,'groupName',job.group_name,'reissue',eco_private.reissued_delivery(job)$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)', $a$'id',j.id,'claimToken',token$a$,
 $b$'id',j.id,'claimToken',token,'reissue',eco_private.reissued_delivery(job)$b$),
 ('public.eco_mutate_commercial_enquiry(jsonb)', $a$update eco_private.whatsapp_deliveries set status='queued',attempts=0$a$,
 $b$update eco_private.whatsapp_deliveries set user_retries=user_retries+1,status='queued',attempts=0$b$),
 ('public.eco_mutate_commercial_enquiry(jsonb)', $a$event=case when status='sent'$a$,
 $b$user_retries=0,event=case when status='sent'$b$),
 ('eco_private.commercial_summary(eco_private.commercial_enquiries)', $a$jsonb_build_object('delivery',d.status)$a$,
 $b$jsonb_build_object('delivery',d.status,'attempts',d.attempts,'userRetries',d.user_retries)$b$),
 ('public.eco_list_enquiry_inbox(jsonb)', $a$ STABLE$a$, $b$ VOLATILE$b$),
 ('public.eco_list_enquiry_inbox(jsonb)', $a$return result;$a$,
 $b$perform eco_private.expire_dispatch();
 select result||jsonb_build_object('deliveryFailures',count(*)) into result
 from eco_private.whatsapp_deliveries d join eco_private.commercial_enquiries e on e.id=d.enquiry_id
 where d.owner_id=m.id and e.owner_id=m.id and e.disposition='open'
   and d.status in ('failed_before_send','manual_review')
   and not exists(select from eco_private.fixture_bookings f where f.enquiry_id=e.id);
 return result;$b$)
 ) as changes(signature,original,replacement)
 loop
  definition:=pg_get_functiondef(patch.signature::regprocedure);
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected definition for % at %',patch.signature,patch.original;
  end if;
  execute replace(definition,patch.original,patch.replacement);
 end loop;
end;$migration$;

-- Immutable escalation per enquiry revision. Only the owner can report a
-- failed retry. The independent notification worker chooses the recipient.
create table eco_private.dispatch_alerts(
 id uuid primary key default gen_random_uuid(), enquiry_id uuid not null, revision integer not null,
 actor_id uuid not null, created_at timestamptz not null default now(),
 mail_state text not null default 'pending' check(mail_state in ('pending','sending','accepted','unconfirmed','failed')),
 mail_claim uuid, mail_after timestamptz not null default now(), mail_attempts integer not null default 0,
 unique(enquiry_id,revision)
);
alter table eco_private.dispatch_alerts enable row level security;
revoke all on eco_private.dispatch_alerts from public,anon,authenticated,service_role;

create function public.eco_report_dispatch(p_id uuid,p_revision integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.admin_writable_member(); contact text; state text;
begin
 perform 1 from eco_private.commercial_enquiries e join eco_private.whatsapp_deliveries d on e.id=d.enquiry_id
 where e.id=p_id and e.revision=p_revision and e.owner_id=actor.id and d.owner_id=actor.id
  and e.disposition='open' and d.centre='singapore' and d.status in ('failed_before_send','manual_review')
  and (d.attempts>=2 or d.user_retries>0)
  and not exists(select from eco_private.fixture_bookings f where f.enquiry_id=e.id)
 for update of e,d;
 if not found then raise exception 'Check the current delivery' using errcode='PT409'; end if;
 select a.phone into contact from eco_private.owner_capabilities o join eco_private.users a on a.id=o.owner_id
 join auth.users au on au.id=a.id and lower(au.email)=lower(a.email) and au.email_confirmed_at is not null
 where a.is_active and a.is_admin and a.deleted_at is null and a.activated_at is not null and a.access_hold_request is null;
 if not found then raise exception 'Administrator unavailable' using errcode='PT409';end if;
 insert into eco_private.dispatch_alerts(enquiry_id,revision,actor_id)
 values(p_id,p_revision,actor.id) on conflict(enquiry_id,revision) do nothing;
 select mail_state into state from eco_private.dispatch_alerts where enquiry_id=p_id and revision=p_revision;
 return jsonb_build_object('state',state,'phone',contact);
end;$$;

create function public.eco_claim_dispatch_mail() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job jsonb;
begin
 perform eco_private.expire_dispatch();
 update eco_private.dispatch_alerts set mail_state='unconfirmed'
 where mail_state='sending' and mail_after<now()-interval '10 minutes';
 with candidate as (
   select r.id,e.reference_number,u.display_name,a.email from eco_private.dispatch_alerts r
   join eco_private.commercial_enquiries e on e.id=r.enquiry_id and e.owner_id=r.actor_id
   join eco_private.users u on u.id=r.actor_id join auth.users au on au.id=u.id
   cross join eco_private.owner_capabilities o join eco_private.users a on a.id=o.owner_id
   join auth.users aa on aa.id=a.id and lower(aa.email)=lower(a.email) and aa.email_confirmed_at is not null
   where r.mail_state='pending' and r.mail_after<=now()
     and a.is_admin and a.is_active and a.deleted_at is null and a.activated_at is not null and a.access_hold_request is null
     and u.is_active and u.deleted_at is null and u.activated_at is not null and u.access_hold_request is null
     and not(coalesce(au.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
     and not(coalesce(aa.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
   order by r.mail_after,r.id limit 1 for update of r skip locked
 )
 update eco_private.dispatch_alerts r set mail_state='sending',mail_claim=gen_random_uuid(),mail_after=now(),mail_attempts=mail_attempts+1
 from candidate c where c.id=r.id
 returning jsonb_build_object('kind','dispatch','id',r.id,'claim',r.mail_claim,'recipient',c.email,
   'member',c.display_name,'reference','ECO-'||lpad(c.reference_number::text,greatest(8,length(c.reference_number::text)),'0')) into job;
 return job;
end;$$;

create function public.eco_finish_dispatch_mail(p_id uuid,p_claim uuid,p_outcome text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_outcome is null or p_outcome not in ('accepted','unconfirmed','retry','failed') then raise exception 'Invalid result' using errcode='22023';end if;
 update eco_private.dispatch_alerts set mail_state=case when p_outcome<>'retry' then p_outcome
   when mail_attempts<5 then 'pending' else 'failed' end,mail_claim=null,mail_after=now()+interval '1 minute'
 where id=p_id and mail_claim=p_claim and mail_state='sending';
 return found;
end;$$;
revoke all on function public.eco_report_dispatch(uuid,integer),public.eco_claim_dispatch_mail(),
 public.eco_finish_dispatch_mail(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.eco_report_dispatch(uuid,integer) to authenticated;
grant execute on function public.eco_claim_dispatch_mail(),public.eco_finish_dispatch_mail(uuid,uuid,text) to service_role;
update eco_private.platform_versions set migration_head='20261223030525'
 where component in ('commercial-enquiries','whatsapp-dispatch','enquiry-inbox');
