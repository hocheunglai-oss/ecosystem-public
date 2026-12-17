-- A notification can cover more than one inbox page. Resolve the email from
-- an owned receipt and update all accepted siblings in a single transaction.
create or replace function public.eco_mutate_enquiry_inbox(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m eco_private.users; rid uuid; mid uuid; action text; prior eco_private.inbox_mutations; row eco_private.inbox_messages; changed integer:=0; result jsonb; normalized jsonb;
begin
 m:=eco_private.admin_writable_member();
 perform eco_private.admin_check_keys(p_input,array['dataMode','requestId','action','id']); perform eco_private.inbox_live(p_input);
 rid:=eco_private.inbox_uuid(p_input,'requestId'); action:=eco_private.inbox_text(p_input,'action',1,20);
 if action not in ('read','dismiss','read-batch','dismiss-batch','dismiss-all') or (action='dismiss-all' and p_input ? 'id') then raise exception 'Invalid inbox action' using errcode='22023'; end if;
 if action<>'dismiss-all' then mid:=eco_private.inbox_uuid(p_input,'id'); end if;
 normalized:=jsonb_build_object('action',action,'id',mid);
 select * into prior from eco_private.inbox_mutations where owner_id=m.id and request_id=rid;
 if found then if prior.input<>normalized then raise exception 'Request conflict' using errcode='PT409'; end if; return prior.result; end if;
 if action='dismiss-all' then
  update eco_private.inbox_messages set dismissed_at=now() where owner_id=m.id and status='accepted' and dismissed_at is null;
  get diagnostics changed=row_count;
 elsif action in ('read-batch','dismiss-batch') then
  select * into row from eco_private.inbox_messages
   where id=mid and owner_id=m.id and status='accepted' and email_batch is not null;
  if not found then raise exception 'Inbox item not found' using errcode='PT404'; end if;
  update eco_private.inbox_messages i
    set read_at=case when action='read-batch' then now() else i.read_at end,
        dismissed_at=case when action='dismiss-batch' then now() else i.dismissed_at end
   where i.owner_id=m.id and i.status='accepted' and i.email_batch=row.email_batch
     and ((action='read-batch' and i.read_at is null) or (action='dismiss-batch' and i.dismissed_at is null));
  get diagnostics changed=row_count;
  select * into strict row from eco_private.inbox_messages where id=mid and owner_id=m.id and status='accepted';
 else
  select * into row from eco_private.inbox_messages where id=mid and owner_id=m.id and status='accepted' for update;
  if not found then raise exception 'Inbox item not found' using errcode='PT404'; end if;
  if (action='read' and row.read_at is null) or (action='dismiss' and row.dismissed_at is null) then
   update eco_private.inbox_messages set read_at=case when action='read' then now() else read_at end,dismissed_at=case when action='dismiss' then now() else dismissed_at end where id=row.id returning * into row; changed:=1;
  end if;
 end if;
 result:=jsonb_build_object('requestId',rid,'action',action,'item',case when action='dismiss-all' then null else eco_private.inbox_item(row) end,'changedCount',changed,'unreadCount',eco_private.inbox_unread(m.id));
 insert into eco_private.inbox_mutations(owner_id,request_id,input,result) values(m.id,rid,normalized,result);
 return result;
end;$$;

update eco_private.platform_versions set migration_head='20261217052400' where component='enquiry-inbox';
