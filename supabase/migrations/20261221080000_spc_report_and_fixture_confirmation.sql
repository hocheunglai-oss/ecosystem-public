-- Keep current_member(), LIVE and Singapore checks. Only the aggregate report
-- becomes company-wide. This grants no detail, editor or raw table access.
do $migration$
declare
  report text := pg_get_functiondef('public.eco_read_port_fixtures(text,text,text,integer)'::regprocedure);
  restricted text := $old$if not (member.is_admin or member.is_spc_trader) then raise exception 'Access denied' using errcode='42501'; end if;$old$;
begin
  if strpos(report,restricted)=0 or strpos(report,'eco_private.current_member()')=0
    or strpos(report,$old$p_mode='statistics' and p_port_id<>'port-singapore'$old$)=0 then
    raise exception 'Unexpected fixture report definition';
  end if;
  execute replace(report,restricted,'');
end;
$migration$;

update eco_private.platform_versions set migration_head='20261221080000' where component='company-trade-reports';
