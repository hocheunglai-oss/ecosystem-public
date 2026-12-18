-- One rate limit for all application instances, browser sessions and cron.
-- Measure from the start so provider latency does not cost another polling interval.
alter table eco_private.inbox_sources add column email_poll_started_at timestamptz;

create function public.eco_claim_due_email_sync(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s eco_private.inbox_sources;
 lease jsonb;
begin
 perform eco_private.inbox_service();
 perform eco_private.admin_check_keys(p_input,array['sourceId','requestId']);
 -- inbox_source locks this row until the shared claim transaction finishes.
 s:=eco_private.inbox_source(eco_private.inbox_uuid(p_input,'sourceId'));
 if s.channel<>'email' then raise exception 'Invalid inbox source' using errcode='22023'; end if;
 if s.lease_expires_at>clock_timestamp()
    or s.email_poll_started_at>clock_timestamp()-interval '5 seconds' then return null; end if;
 -- Keep the existing Retry-After check, lease token, cutover and cursor.
 lease:=public.eco_claim_inbox_source(p_input);
 update eco_private.inbox_sources set email_poll_started_at=clock_timestamp() where id=s.id;
 return lease;
end;$$;

revoke all on function public.eco_claim_due_email_sync(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_claim_due_email_sync(jsonb) to service_role;
update eco_private.platform_versions set migration_head='20261218101501' where component='enquiry-inbox';
