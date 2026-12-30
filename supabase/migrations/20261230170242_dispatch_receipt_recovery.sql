-- An outstanding receipt never confers permission to send. Old, unreserved
-- attempts have no proof handle. A new claim invalidates all older evidence.
alter table eco_private.whatsapp_deliveries
  add column proof_since timestamptz,
  add column proof_lead uuid,
  add column watching boolean not null default false;

create unique index whatsapp_one_click_in_flight on eco_private.whatsapp_deliveries(centre)
  where status in ('claimed','sending') and not watching and coalesce(bundle_position,1)=1;
drop index eco_private.whatsapp_deliveries_in_flight;
create index whatsapp_receipt_lookup on eco_private.whatsapp_deliveries(claim_token)
  where proof_since is not null and status in ('sending','manual_review');

create function eco_private.reset_dispatch_proof() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.claim_token is distinct from old.claim_token or new.status not in ('sending','manual_review') then
    new.proof_since:=null;
    new.proof_lead:=null;
  end if;
  if new.status<>'sending' then new.watching:=false; end if;
  return new;
end;$$;
revoke all on function eco_private.reset_dispatch_proof() from public,anon,authenticated,service_role;
create trigger reset_dispatch_proof before update on eco_private.whatsapp_deliveries
  for each row execute function eco_private.reset_dispatch_proof();

-- Serialize with the original envelope before granting a STEM. An individual
-- assignment cannot silently rewrite or deliver part of an approved batch.
create or replace function eco_private.require_open_enquiry_for_stem()
returns trigger language plpgsql set search_path='' as $$
declare envelope uuid; delivery eco_private.whatsapp_deliveries;
begin
  if new.enquiry_id is null then return new; end if;
  perform 1 from eco_private.commercial_enquiries
    where id=new.enquiry_id and status='confirmed' and disposition='open' for update;
  if not found then raise exception 'Enquiry is no longer open' using errcode='PT409'; end if;
  select bundle_id into envelope from eco_private.whatsapp_deliveries where enquiry_id=new.enquiry_id;
  if envelope is not null then
    perform 1 from eco_private.whatsapp_deliveries where bundle_id=envelope and bundle_position=1 for update;
  end if;
  select * into delivery from eco_private.whatsapp_deliveries where enquiry_id=new.enquiry_id for update;
  if delivery.status='sending' and not delivery.watching then
    raise exception 'Wait for the WhatsApp delivery to finish' using errcode='PT409';
  end if;
  if delivery.status in ('queued','claimed') then
    if delivery.bundle_id is not null then
      -- The existing bundle trigger detaches all rows on a safe failure.
      update eco_private.whatsapp_deliveries set status='failed_before_send',claim_token=null,
        lease_until=null,updated_at=clock_timestamp() where bundle_id=delivery.bundle_id;
    end if;
    update eco_private.whatsapp_deliveries set status='withdrawn',claim_token=null,
      lease_until=null,updated_at=clock_timestamp() where enquiry_id=new.enquiry_id;
  end if;
  return new;
end;$$;

-- The existing owner-only health channel carries one notice per envelope.
-- Only the worker advertising support for reference-based alerts can claim it.
alter table eco_private.dispatch_health_notices
  drop constraint dispatch_health_notices_reason_check,
  add constraint dispatch_health_notices_reason_check check(reason in ('offline','screen','renew14','renew1','receipt','duplicate')),
  add column delivery_claim uuid unique,
  add column delivery_id uuid;

create function eco_private.queue_delivery_issue(item eco_private.whatsapp_deliveries, cause text)
returns boolean language plpgsql set search_path='' as $$
begin
  if cause='receipt' and (item.proof_lead is distinct from item.enquiry_id or item.proof_since is null
      or item.proof_since>clock_timestamp()-interval '60 seconds') then return false; end if;
  insert into eco_private.dispatch_health_notices(issued_at,reason,last_ready,whatsapp_state,delivery_claim,delivery_id)
    select d.issued_at,cause,coalesce(d.last_seen_at,d.issued_at),'pending',item.claim_token,item.enquiry_id
    from eco_private.whatsapp_dispatchers d where d.centre=item.centre
    on conflict(delivery_claim) do nothing;
  return found;
end;$$;
revoke all on function eco_private.queue_delivery_issue(eco_private.whatsapp_deliveries,text)
  from public,anon,authenticated,service_role;

create function public.eco_claim_dispatch_issue() returns jsonb
language plpgsql security definer set search_path='' as $$
declare job jsonb;
begin
  -- Independent minute worker also catches a disconnected or crashed client.
  perform eco_private.queue_delivery_issue(d,'receipt') from eco_private.whatsapp_deliveries d
    where d.centre='singapore' and d.status in ('sending','manual_review') and d.proof_since<=now()-interval '60 seconds'
      and d.enquiry_id=d.proof_lead and d.claim_token is not null
      and not exists(select from eco_private.dispatch_health_notices n where n.delivery_claim=d.claim_token);
  with candidate as (
    select n.id,a.email,e.reference_number,case when n.whatsapp_state='pending'
      and a.phone ~ '^\+[1-9][0-9]{7,14}$' then a.phone end as phone
    from eco_private.dispatch_health_notices n
    join eco_private.whatsapp_deliveries d on d.enquiry_id=n.delivery_id and d.claim_token=n.delivery_claim
    join eco_private.commercial_enquiries e on e.id=d.enquiry_id and e.owner_id=d.owner_id
    cross join eco_private.owner_capabilities o join eco_private.users a on a.id=o.owner_id
    join auth.users aa on aa.id=a.id and lower(aa.email)=lower(a.email) and aa.email_confirmed_at is not null
    where n.mail_state='pending' and n.mail_after<=now() and d.centre='singapore'
      and ((n.reason='duplicate' and d.status='failed_before_send') or
        (n.reason='receipt' and d.status in ('sending','manual_review') and d.proof_lead=d.enquiry_id))
      and a.is_admin and a.is_active and a.deleted_at is null and a.activated_at is not null and a.access_hold_request is null
      and not(coalesce(aa.raw_app_meta_data,'{}'::jsonb) ? 'eco_verification')
    order by n.mail_after,n.id limit 1 for update of n,d skip locked
  )
  update eco_private.dispatch_health_notices n set mail_state='sending',mail_claim=gen_random_uuid(),
    whatsapp_state=case when c.phone is not null then 'sending' when n.whatsapp_state='pending' then 'failed' else n.whatsapp_state end,
    mail_after=now(),attempts=attempts+1
  from candidate c where c.id=n.id
  returning jsonb_strip_nulls(jsonb_build_object('kind','dispatcher','id',n.id,'claim',n.mail_claim,
    'recipient',c.email,'phone',c.phone,'reason',n.reason,
    'reference','ECO-'||lpad(c.reference_number::text,greatest(8,length(c.reference_number::text)),'0'))) into job;
  return job;
end;$$;
revoke all on function public.eco_claim_dispatch_issue() from public,anon,authenticated,service_role;
grant execute on function public.eco_claim_dispatch_issue() to service_role;

-- Patch only the reviewed state transitions. Fail the migration on drift.
do $patch$
declare change record; definition text;
begin
 for change in select * from (values
 ('public.eco_claim_dispatch_health(boolean)',
  $a$where r.mail_state='pending' and r.mail_after<=now()$a$,
  $b$where r.delivery_claim is null and r.mail_state='pending' and r.mail_after<=now()$b$),
 ('eco_private.expire_dispatch()',
  $a$claim_token=null,lease_until=null,updated_at=stamp,
   outage=$a$,
  $b$claim_token=case when status='sending' and proof_since is not null then claim_token end,
   lease_until=null,updated_at=stamp,
   outage=$b$),
 ('eco_private.dispatch_outage()',
  $a$j.status in ('claimed','sending') and j.lease_until$a$,
  $b$j.status in ('claimed','sending') and not j.watching and j.lease_until$b$),
 ('public.eco_renew_dispatcher(text,text)',
  $a$status in ('claimed','sending') and lease_until>stamp$a$,
  $b$status in ('claimed','sending') and not watching and lease_until>stamp$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$'reserve','sent','review','failed-before-send'$a$,
  $b$'reserve','sent','review','failed-before-send','duplicate','watch'$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$where centre=device.centre and status in ('claimed','sending'))$a$,
  $b$where centre=device.centre and status in ('claimed','sending') and not watching)$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$if not found then return eco_private.dispatch_check(device,p_action,p_enquiry,p_claim,stamp); end if;$a$,
  $b$if not found then
      if p_action in ('watch','duplicate') then return '{"accepted":false}'::jsonb; end if;
      return eco_private.dispatch_check(device,p_action,p_enquiry,p_claim,stamp);
    end if;
    -- Only the original lead can prove a click. Expiration detaches a batch,
    -- so use the immutable attempt identity, never a now-reused bundle or text.
    if p_action in ('watch','sent') and job.status in ('sending','manual_review')
        and job.proof_lead=p_enquiry and job.proof_since is not null then
      if p_action='sent' then
        if job.status='sending' and not job.watching and job.lease_until>stamp then
          update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre and not paused;
        end if;
        update eco_private.whatsapp_deliveries set status='sent',lease_until=null,updated_at=stamp
          where centre=device.centre and proof_lead=p_enquiry and claim_token=p_claim
            and status in ('sending','manual_review');
        return '{"accepted":true}'::jsonb;
      end if;
      if stamp<job.proof_since+interval '10 seconds' then return '{"accepted":false}'::jsonb; end if;
      if job.status='sending' then
        if not job.watching and job.lease_until>stamp then
          update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre and not paused;
        end if;
        update eco_private.whatsapp_deliveries set watching=true,lease_until=stamp+interval '3 minutes'
          where centre=device.centre and proof_lead=p_enquiry and claim_token=p_claim and status='sending';
      end if;
      return jsonb_build_object('accepted',true,'groupName',job.group_name,
        'wake',eco_private.queue_delivery_issue(job,'receipt'));
    end if;
    if p_action='watch' or (p_action='sent' and job.status='sending' and job.proof_lead<>p_enquiry) then
      return '{"accepted":false}'::jsonb;
    end if;
    if p_action='duplicate' then
      if job.status='failed_before_send' then return '{"accepted":true}'::jsonb; end if;
      if job.status<>'claimed' or job.lease_until<=stamp then return '{"accepted":false}'::jsonb; end if;
      -- Preserve readiness for the next enquiry before releasing a slow search.
      update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre and not paused;
      update eco_private.whatsapp_deliveries set status='failed_before_send',lease_until=null,updated_at=stamp
        where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
      return jsonb_build_object('accepted',true,'wake',eco_private.queue_delivery_issue(job,'duplicate'));
    end if;$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$set status='sending',lease_until=stamp+interval '45 seconds',updated_at=stamp$a$,
  $b$set status='sending',lease_until=stamp+interval '80 seconds',updated_at=stamp,
      proof_lead=job.enquiry_id,proof_since=stamp$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$set status=case when p_action='sent' then 'sent' else 'manual_review' end,
        lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
      return$a$,
  $b$set status=case when p_action='sent' then 'sent' else 'manual_review' end,
        lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
      if p_action='review' and eco_private.queue_delivery_issue(job,'receipt') then
        return '{"accepted":true,"wake":true}'::jsonb;
      end if;
      return$b$),
 ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
  $a$perform 1 from eco_private.whatsapp_routes r join$a$,
  $b$-- Also stop a queued legacy job whose STEM predates this guard.
  if exists(select from eco_private.fixture_bookings f join eco_private.whatsapp_deliveries d on d.enquiry_id=f.enquiry_id
      where d.enquiry_id=job.enquiry_id or d.bundle_id=job.bundle_id) then
    update eco_private.whatsapp_deliveries set status='failed_before_send',claim_token=null,
      lease_until=null,updated_at=stamp where enquiry_id=job.enquiry_id or bundle_id=job.bundle_id;
    if p_action='claim' then return '{"job":null}'::jsonb; end if;
    return '{"accepted":false}'::jsonb;
  end if;
  perform 1 from eco_private.whatsapp_routes r join$b$)
 ) as changes(signature,anchor,replacement)
 loop
   definition:=pg_get_functiondef(change.signature::regprocedure);
   if array_length(string_to_array(definition,change.anchor),1) is distinct from 2 then
     raise exception 'Unexpected definition for %',change.signature;
   end if;
   execute replace(definition,change.anchor,change.replacement);
 end loop;
end;$patch$;

update eco_private.platform_versions set migration_head='20261230170242' where component='whatsapp-dispatch';
