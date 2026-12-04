-- Shared Singapore summaries for the Chrome board. Contact routes, raw sources,
-- internal references, buyer names, free-form notes and prices stay private.
create index commercial_spc_speed_board_recency on eco_private.commercial_enquiries(updated_at desc,id desc)
  where status='confirmed' and port->>'countryCode'='SG';

create function public.eco_get_spc_speed_board() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.current_member();
begin
  if not (actor.is_admin or actor.is_spc_trader)
    or exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Access denied' using errcode='42501';
  end if;
  return jsonb_build_object('items',coalesce((
    select jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision,'buyerTrader',r.owner_name,
      'vessel',r.reviewed->>'vessel','imo',r.reviewed->>'imo','eta',r.reviewed->>'eta','products',r.reviewed->'products',
      'rmk',r.reviewed->'rmk','viscosity',r.reviewed->'viscosity','specialTerms',eco_private.whatsapp_special_terms(r.reviewed->>'remarks'),
      'updatedAt',r.updated_at,'event',coalesce(d.event,'created'),'delivery',d.status,'status',
      case when r.disposition<>'open' then r.disposition when f.cancelled_at is not null then 'cancelled'
        when f.confirmed_at is not null then 'stem' else 'open' end) order by r.updated_at desc,r.id desc)
    from (
      select e.* from eco_private.commercial_enquiries e
      join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
      where e.status='confirmed' and e.port->>'countryCode'='SG'
      order by e.updated_at desc,e.id desc limit 50
    ) r
    left join eco_private.whatsapp_deliveries d on d.enquiry_id=r.id
    left join eco_private.fixture_bookings f on f.enquiry_id=r.id and f.deleted_at is null
  ),'[]'::jsonb));
end;
$$;
revoke all on function public.eco_get_spc_speed_board() from public,anon,authenticated,service_role;
grant execute on function public.eco_get_spc_speed_board() to authenticated;
update eco_private.platform_versions set migration_head='20261204023418' where component='commercial-enquiries';
