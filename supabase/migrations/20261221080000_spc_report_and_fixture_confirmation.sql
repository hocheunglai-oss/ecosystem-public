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

-- Keep confirmation time and actor paired, with the existing user foreign key.
-- The two identities can differ when a colleague confirms the booking.
alter table eco_private.fixture_bookings
  drop constraint fixture_bookings_check2,
  add constraint fixture_confirmation_actor check ((confirmed_at is null) = (confirmed_by is null));

-- The supplier trader is still credited. Any SPC trader or admin can work
-- the booking. Keep the prior authority for deletion and imported cancellations.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('eco_private.fixture_register_rows(eco_private.users,uuid,boolean,boolean)',
     $a$'canEdit',h.can_edit,$a$,
     $b$'canEdit',h.can_edit or member.is_spc_trader,'canDelete',h.can_edit,$b$),
    ('eco_private.fixture_register_rows(eco_private.users,uuid,boolean,boolean)',
     $a$'canEdit',member.is_admin or member.id=b.supplier_trader_id,$a$,
     $b$'canEdit',member.is_admin or member.is_spc_trader,'canDelete',member.is_admin or member.id=b.supplier_trader_id,$b$),
    ('eco_private.fixture_register_rows(eco_private.users,uuid,boolean,boolean)',
     $a$(b.confirmed_at is not null and member.is_spc_trader)$a$,
     $b$member.is_spc_trader$b$),
    ('public.eco_get_fixtures(jsonb)',
     $a$(booking.confirmed_at is not null and actor.is_spc_trader)$a$,
     $b$actor.is_spc_trader$b$),
    ('eco_private.fixture_details(eco_private.fixture_bookings,eco_private.users)',
     $a$p_actor.id=p.supplier_trader_id and p_actor.is_spc_trader$a$,
     $b$(p_actor.is_admin or p_actor.is_spc_trader)$b$),
    ('public.eco_mutate_fixture(jsonb)',
     $a$booking.supplier_trader_id<>actor.id or not actor.is_spc_trader$a$,
     $b$booking.deleted_at is not null or not (actor.is_spc_trader or actor.is_admin)$b$),
    ('public.eco_mutate_fixture(jsonb)',
     $a$Assigned SPC supplier trader required$a$,
     $b$SPC trader or administrator required$b$),
    ('eco_private.fixture_editor(eco_private.users,uuid)',
     $a$detail is null or eco_private.fixture_can_cancel(b,p_actor)$a$,
     $b$case when detail is null then row_data.item->>'canDelete'='true' else eco_private.fixture_can_cancel(b,p_actor) end$b$),
    ('eco_private.fixture_editor(eco_private.users,uuid)',
     $a$'canCancel',case when detail is null then$a$,
     $b$'canCancel',case when detail is null then row_data.item->>'canDelete'='true' and$b$),
    ('public.eco_mutate_fixture_register(jsonb)',
     $a$Assigned SPC supplier trader required$a$,
     $b$Fixture confirmation is unavailable$b$),
    ('public.eco_mutate_fixture_register(jsonb)',
     $a$editor:=eco_private.fixture_editor(actor,fixture_id);$a$,
     $b$editor:=eco_private.fixture_editor(actor,fixture_id);
  if (operation='delete' and editor->'item'->>'canDelete' is distinct from 'true')
    or (operation='restore' and not actor.is_admin) then
    raise exception 'Fixture deletion or recovery is unavailable' using errcode='42501';
  end if;$b$),
    ('public.eco_change_fixture_cancellation(jsonb)',
     $a$editor:=eco_private.fixture_editor(actor,fixture_id);$a$,
     $b$editor:=eco_private.fixture_editor(actor,fixture_id);
    if imported and editor->'item'->>'canDelete' is distinct from 'true' then
      raise exception 'Fixture cancellation is unavailable' using errcode='42501';
    end if;$b$)
  ) as changes(signature,original,replacement)
  loop
    definition:=pg_get_functiondef(patch.signature::regprocedure);
    if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original) then
      raise exception 'Unexpected fixture definition for %',patch.signature;
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;
end;
$migration$;
