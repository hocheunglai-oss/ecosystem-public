-- A live lease proves readiness while the worker is busy. When a valid receipt
-- releases it, start the usual 15-second freshness window from that receipt.
-- Replayed, expired and refused receipts cannot keep an absent worker online.
do $migration$
declare
  definition text:=pg_get_functiondef('public.eco_whatsapp_dispatch(text,text,uuid,uuid)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ($a$if p_action in ('heartbeat','claim') then$a$,
     $b$if device.paused and p_action='reserve' then return '{"accepted":false}'::jsonb; end if;
  if p_action in ('heartbeat','claim') then$b$),
    ($a$if p_action='failed-before-send' and job.status='claimed' then$a$,
     $b$if p_action='failed-before-send' and job.status='claimed' then
      update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre and not paused;$b$),
    ($a$if p_action='sent' and job.status='sending' or p_action='review' then$a$,
     $b$if p_action='sent' and job.status='sending' or p_action='review' then
      update eco_private.whatsapp_dispatchers set last_seen_at=stamp where centre=device.centre and not paused;$b$)
  ) as changes(original,replacement)
  loop
    if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
      raise exception 'Unexpected dispatcher definition';
    end if;
    definition:=replace(definition,patch.original,patch.replacement);
  end loop;
  execute definition;
end;$migration$;

update eco_private.platform_versions set migration_head='20261224023400' where component='whatsapp-dispatch';
