-- One Graph delivery, one transaction. The first receipt keeps the provider ID
-- for existing lookup/checkpoint callers. No separate copy of the body is kept.
create function public.eco_ingest_email_batch(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s eco_private.inbox_sources;
 items jsonb := p_input->'items';
 base jsonb;
 n integer;
 total_bytes integer := 0;
 original_id text;
 child_prefix text;
 first_receipt jsonb;
 receipt jsonb;
 first_owner uuid;
 item_owner uuid;
begin
 perform eco_private.inbox_service();
 perform eco_private.admin_check_keys(p_input,array['sourceId','leaseToken','provider','accountId','destinationId',
  'messageId','senderIdentity','identityNamespace','identityVerified','receivedAt','subject','items']);
 if jsonb_typeof(items) is distinct from 'array' then
  raise exception 'Invalid inbox batch' using errcode='22023';
 end if;
 n := jsonb_array_length(items);
 if n not between 1 and 60 then raise exception 'Invalid inbox batch' using errcode='22023'; end if;
 for i in 0..n-1 loop
  if jsonb_typeof(items->i)<>'string' or (items->>i) !~ '[^[:space:]]' then
   raise exception 'Invalid inbox text' using errcode='22023';
  end if;
  total_bytes := total_bytes + octet_length(items->>i);
  if total_bytes>120000 then raise exception 'Invalid inbox batch size' using errcode='22023'; end if;
 end loop;

 original_id := eco_private.inbox_text(p_input,'messageId',1,1024);
 -- Colons are outside Graph's base64 alphabet. Keep ordinal keys independent
 -- of content so changed items conflict with the existing receipt fingerprint.
 if original_id like 'eco:email:%' then raise exception 'Invalid inbox message ID' using errcode='22023'; end if;
 child_prefix := 'eco:email:' || encode(sha256(convert_to(original_id,'UTF8')),'hex') || ':';
 base := p_input - 'items';

 -- Match eco_ingest_enquiry's lock order. Hold both locks across all receipts.
 perform pg_advisory_xact_lock(1857,2026);
 s := eco_private.inbox_source(eco_private.inbox_uuid(p_input,'sourceId'));
 if s.channel<>'email' then raise exception 'Inbox source mismatch' using errcode='42501'; end if;
 perform eco_private.inbox_fence(s,p_input);

 for i in 1..n loop
  receipt := public.eco_ingest_enquiry(base || jsonb_build_object(
   'messageId',case when i=1 then original_id else child_prefix || i end,
   'rawText',items->>(i-1)));
  select owner_id into strict item_owner from eco_private.inbox_messages
   where id=(receipt->>'id')::uuid and source_id=s.id and channel='email';
  if i=1 then
   first_receipt := receipt;
   first_owner := item_owner;
  elsif item_owner is distinct from first_owner
     or (receipt - 'id') is distinct from (first_receipt - 'id') then
   -- Never mix fresh and duplicate rows, owners, or quarantine outcomes.
   raise exception 'Inbox delivery conflict' using errcode='PT409';
  end if;
 end loop;

 -- The bounded set of indexed ordinal keys is the manifest. Also reject
 -- omitted trailing receipts, including a retry reduced to a single item.
 if exists(select 1 from eco_private.inbox_messages
  where provider=s.provider and account_id=s.account_id and destination_id=s.destination_id
   and provider_message_id=any(array(select child_prefix || i from generate_series(n+1,60) i))) then
  raise exception 'Inbox delivery conflict' using errcode='PT409';
 end if;
 perform eco_private.inbox_fence(s,p_input);
 return first_receipt || jsonb_build_object('itemCount',n);
end;$$;

revoke all on function public.eco_ingest_email_batch(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_ingest_email_batch(jsonb) to service_role;

update eco_private.platform_versions set migration_head='20261216050000' where component='enquiry-inbox';
