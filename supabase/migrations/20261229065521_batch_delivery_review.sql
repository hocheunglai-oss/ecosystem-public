-- Cancel through the same owner, revision and history checks as individual cancel.
-- No resend, no change to the recorded receipt and no in-flight jobs.
do $migration$
declare patch record; definition text;
begin
 for patch in select * from (values
 ('public.eco_sent_email_batch(jsonb)',
  $a$operation='cancel-batch' and coalesce(target#>>'{queue,delivery}','') not in ('sent','failed_before_send')$a$,
  $b$operation='cancel-batch' and coalesce(target#>>'{queue,delivery}','') not in ('sent','failed_before_send','manual_review')$b$),
 -- The most recent failure lets a local dismissal survive a refresh without hiding a new failure of the same size.
 ('public.eco_list_enquiry_inbox(jsonb)',
  $a$jsonb_build_object('deliveryFailures',count(*))$a$,
  $b$jsonb_strip_nulls(jsonb_build_object('deliveryFailures',count(*),
     'deliveryFailureVersion',(extract(epoch from max(d.updated_at))*1000000)::bigint))$b$),
 ('eco_private.remember_imo(jsonb,timestamptz)',
  $a$|krs\.co\.kr)$a$, $b$|krs\.co\.kr|atlas\.flexport\.com)$b$)
 ) as changes(signature,original,replacement)
 loop
  definition:=pg_get_functiondef(patch.signature::regprocedure);
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected definition for %',patch.signature;
  end if;
  execute replace(definition,patch.original,patch.replacement);
 end loop;
end;$migration$;
update eco_private.platform_versions set migration_head='20261229065521' where component='commercial-enquiries';
