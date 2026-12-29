-- Group only open rows with the same owner and actual destination. Keep names out
-- of the feed and invalidate cached rows when the assigned destination changes.
do $migration$
declare patch record; definition text := pg_get_functiondef('public.eco_read_supplier_board(text,uuid[],uuid,integer)'::regprocedure);
begin
 for patch in select * from (values
  ($a$select e.*,d.status delivery,$a$,
   $b$select e.*,d.status delivery,
      md5(concat_ws('|', e.owner_id, coalesce(d.group_name,r.group_name))) reply_scope,$b$),
  ($a$trade_status,can_reply,owner_name,$a$,
   $b$trade_status,can_reply,reply_scope,owner_name,$b$),
  ($a$'canReply',b.can_reply,$a$,
   $b$'canReply',b.can_reply,'replyScope',case when b.can_reply then b.reply_scope end,$b$)
 ) as changes(original,replacement)
 loop
  if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
    raise exception 'Unexpected supplier board definition';
  end if;
  definition:=replace(definition,patch.original,patch.replacement);
 end loop;
 execute definition;
end;$migration$;
update eco_private.platform_versions set migration_head='20261229072726' where component='commercial-enquiries';
