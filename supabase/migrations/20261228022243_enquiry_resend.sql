-- The group button and the locked batch write use the same eligibility,
-- including members beyond the current workbench page.
create function eco_private.resendable_batch_items(p_owner uuid,p_batch uuid)
returns setof uuid language sql stable set search_path='' as $$
  select e.id from eco_private.inbox_messages m
  join eco_private.commercial_enquiries e on e.inbox_id=m.id
  join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
  where m.email_batch=p_batch and m.owner_id=p_owner and m.status='accepted'
    and e.owner_id=p_owner and e.status='confirmed' and e.disposition='open' and e.port->>'countryCode'='SG'
    and d.owner_id=p_owner and d.centre='singapore' and d.event='created'
    and d.status in ('failed_before_send','manual_review')
    and not exists(select from eco_private.fixture_bookings f where f.enquiry_id=e.id)
    and exists(select from eco_private.commercial_enquiry_mutations r
      where r.actor_id=p_owner and r.input->>'action'='confirm-batch' and r.input->>'batchId'=p_batch::text
        and (r.result->'ids') ? e.id::text)
    and not exists(select from eco_private.commercial_enquiry_history h
      where h.enquiry_id=e.id and h.action in ('amend','reoffer'))
    and exists(select from eco_private.whatsapp_routes r where r.owner_id=p_owner and r.centre=d.centre
      and r.enabled_at=d.route_enabled_at and d.group_name in (r.group_name,r.msc_group_name))
$$;
revoke all on function eco_private.resendable_batch_items(uuid,uuid) from public,anon,authenticated,service_role;

-- Preserve the previous delivery state in history. An explicit resend of an
-- uncertain delivery is not a claim that the first message was never sent.
do $migration$
declare patch record; definition text;
begin
 for patch in select * from (values
 ('eco_private.commercial_summary(eco_private.commercial_enquiries)',
  $a$'batchPosition',m.batch_position)$a$,
  $b$'batchPosition',m.batch_position) ||
      case when r.owner_id=auth.uid() and r.status='confirmed'
        then jsonb_build_object('batchCanResend',exists(select from eco_private.resendable_batch_items(r.owner_id,m.email_batch)))
        else '{}'::jsonb end$b$),
 ('public.eco_mutate_commercial_enquiry(jsonb)',
  $a$action:=p_input->>'action';$a$,
  $b$action:=p_input->>'action';
  if action='resend-unconfirmed' then action:='retry-delivery'; end if;$b$),
 ('public.eco_mutate_commercial_enquiry(jsonb)',
  $a$if delivery.status is distinct from 'failed_before_send' then$a$,
  $b$if p_input->>'action'='resend-unconfirmed' then
          if delivery.status is distinct from 'manual_review' then
            raise exception 'WhatsApp delivery changed' using errcode='PT409';
          end if;
        elsif delivery.status is distinct from 'failed_before_send' then$b$),
 ('public.eco_sent_email_batch(jsonb)',
  $a$d.status='failed_before_send' and d.event='created'
      and exists(select 1 from eco_private.commercial_enquiry_mutations r
        where r.actor_id=actor.id and r.input->>'action'='confirm-batch' and r.input->>'batchId'=batch::text
          and (r.result->'ids') ? e.id::text)
      and not exists(select 1 from eco_private.commercial_enquiry_history h
        where h.enquiry_id=e.id and h.action in ('amend','reoffer'))
      and exists(select 1 from eco_private.whatsapp_routes r where r.owner_id=actor.id and r.centre=d.centre
        and r.enabled_at=d.route_enabled_at and d.group_name in (r.group_name,r.msc_group_name))$a$,
  $b$d.status='failed_before_send' and e.id in (select eco_private.resendable_batch_items(actor.id,batch)),
      'canResendUnconfirmed',d.status='manual_review' and e.id in (select eco_private.resendable_batch_items(actor.id,batch))$b$),
 ('public.eco_sent_email_batch(jsonb)',
  $a$perform eco_private.commercial_keys(item,array['id','expectedRevision']);$a$,
  $b$perform eco_private.commercial_keys(item-'unconfirmed',array['id','expectedRevision']);
    if item ? 'unconfirmed' and (operation<>'retry-batch' or item->'unconfirmed' is distinct from 'true'::jsonb) then
      raise exception 'Invalid resend' using errcode='22023';
    end if;$b$),
 ('public.eco_sent_email_batch(jsonb)',
  $a$target->'canResend' is distinct from 'true'::jsonb$a$,
  $b$target->(case when item ? 'unconfirmed' then 'canResendUnconfirmed' else 'canResend' end) is distinct from 'true'::jsonb$b$),
 ('public.eco_sent_email_batch(jsonb)',
  $a$perform public.eco_mutate_commercial_enquiry(item||jsonb_build_object($a$,
  $b$perform public.eco_mutate_commercial_enquiry((item-'unconfirmed')||jsonb_build_object($b$),
 ('public.eco_sent_email_batch(jsonb)',
  $a$'action',case when operation='retry-batch' then 'retry-delivery'$a$,
  $b$'action',case when item ? 'unconfirmed' then 'resend-unconfirmed' when operation='retry-batch' then 'retry-delivery'$b$)
 ) as changes(signature,original,replacement)
 loop
  definition:=pg_get_functiondef(patch.signature::regprocedure);
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected resend definition for % at %',patch.signature,patch.original;
  end if;
  execute replace(definition,patch.original,patch.replacement);
 end loop;
end;$migration$;
update eco_private.platform_versions set migration_head='20261228022243' where component='commercial-enquiries';
