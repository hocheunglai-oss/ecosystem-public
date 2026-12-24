-- Use the same reviewed imports, confirmed bookings and membership check as port prices.
-- Return only counts for the directory and only the requested supplier's lines for a quick view.
create function public.eco_supplier_fixtures(p_port_id text, p_supplier_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  member eco_private.users := eco_private.current_member();
  port jsonb := eco_private.supplier_port(p_port_id);
begin
  if port is null then raise exception 'Invalid port' using errcode='22023'; end if;
  if p_supplier_id is null then
    return (
      select coalesce(jsonb_object_agg(supplier_id, bookings), '{}'::jsonb)
      from (
        select l.supplier_id, count(distinct l.booking_id) as bookings
        from eco_private.port_report_lines(member,port,null,null) l
        where not l.cancelled group by l.supplier_id
      ) counts
    );
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(booking) order by date desc,id), '[]'::jsonb)
    from (
      select l.booking_id as id,l.fixture_date as date,l.vessel,
        jsonb_agg(jsonb_build_object('grade',l.grade,'quantity',l.quantity_text,
          'price',l.price,'recordedPrice',l.recorded_price) order by l.line_position) as lines
      from eco_private.port_report_lines(member,port,null,null) l
      where not l.cancelled and l.supplier_id=p_supplier_id
      group by l.booking_id,l.fixture_date,l.vessel
    ) booking
  );
end;
$$;
revoke all on function public.eco_supplier_fixtures(text,uuid) from public,anon,service_role;
grant execute on function public.eco_supplier_fixtures(text,uuid) to authenticated;

insert into eco_private.platform_versions(component,migration_head) values('supplier-fixture-reports','20261224090000');
