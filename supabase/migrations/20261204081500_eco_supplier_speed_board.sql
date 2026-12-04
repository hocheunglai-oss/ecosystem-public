-- Board summaries contain just the message fields traders can forward.
create function eco_private.board_message(review jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
  select jsonb_build_object('vessel',coalesce(review->>'vessel',''),'imo',coalesce(review->>'imo',''),
    'eta',coalesce(review->>'eta',''),'rmk',coalesce(review->'rmk','false'),
    'viscosity',coalesce(review->'viscosity','[]'),'specialTerms',eco_private.whatsapp_special_terms(review->>'remarks'),
    'products',coalesce((select jsonb_agg(jsonb_build_object('grade',p->>'grade','quantityText',p->>'quantityText') order by n)
      from jsonb_array_elements(review->'products') with ordinality as lines(p,n)),'[]'));
$$;
revoke all on function eco_private.board_message(jsonb) from public,anon,authenticated,service_role;

-- First request gets the window. Subsequent requests get a small fingerprint or
-- the ordered index; only entries whose keys have changed need to be fetched.
create function public.eco_read_supplier_board(p_token text default null, p_ids uuid[] default null,
  p_reply uuid default null, p_revision integer default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor eco_private.users:=eco_private.current_member(); result jsonb;
begin
  if not (actor.is_admin or actor.is_spc_trader)
    or exists(select 1 from eco_private.role_previews where user_id=actor.id and session_id::text=auth.jwt()->>'session_id') then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if (p_token is not null and p_token !~ '^[0-9a-f]{32}$') or cardinality(p_ids)>50 then
    raise exception 'Invalid board query' using errcode='22023';
  end if;
  if p_reply is not null then
    select jsonb_build_object('group',r.group_name) into result
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    join eco_private.whatsapp_routes r on r.centre=q.centre and r.owner_id=e.owner_id
    left join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
    where e.id=p_reply and e.revision=p_revision and e.status='confirmed' and e.port->>'countryCode'='SG'
      and (d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name));
    return coalesce(result,'{"group":null}'::jsonb);
  end if;
  with recent as materialized (
    select e.id,e.revision,e.updated_at,e.confirmed_at,e.owner_id,e.owner_name,e.disposition
    from eco_private.commercial_enquiries e
    join eco_private.commercial_enquiry_queue q on q.enquiry_id=e.id and q.centre='singapore'
    where e.status='confirmed' and e.port->>'countryCode'='SG'
    order by e.updated_at desc,e.id desc limit 250
  ), board as materialized (
    select e.*,d.status delivery,
      case when e.disposition<>'open' then e.disposition when f.cancelled_at is not null then 'cancelled'
        when f.confirmed_at is not null then 'stem' else 'open' end trade_status,
      (r.owner_id is not null and (d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name))) can_reply
    from recent e left join eco_private.whatsapp_deliveries d on d.enquiry_id=e.id
    left join eco_private.fixture_bookings f on f.enquiry_id=e.id and f.deleted_at is null
    left join eco_private.whatsapp_routes r on r.centre='singapore' and r.owner_id=e.owner_id
  ), keyed as materialized (
    select b.*,md5(concat_ws('|',revision,delivery,trade_status,can_reply,owner_name)) k from board b
  ), summary as (
    select md5(coalesce(string_agg(id::text||k,',' order by updated_at desc,id desc),'')) token from keyed
  )
  select case
    when p_ids is null and s.token=p_token then jsonb_build_object('token',s.token)
    when p_ids is null and p_token is not null then jsonb_build_object('token',s.token,'index',coalesce((
      select jsonb_agg(jsonb_build_array(id,k) order by updated_at desc,id desc) from keyed),'[]'))
    else jsonb_build_object('token',s.token,'items',coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'key',b.k,'revision',b.revision,'buyerTrader',b.owner_name,
        'updatedAt',b.updated_at,'createdAt',b.confirmed_at,'delivery',b.delivery,'status',b.trade_status,'canReply',b.can_reply,
        'event',coalesce(h.action,'created'),'eventRevision',coalesce(h.revision,0),'message',eco_private.board_message(e.reviewed),
        'previous',eco_private.board_message(h.details->'previousReview')) order by b.updated_at desc,b.id desc)
      from keyed b join eco_private.commercial_enquiries e on e.id=b.id
      left join lateral (select action,revision,details from eco_private.commercial_enquiry_history
        where enquiry_id=b.id and action in ('amend','reoffer') order by revision desc limit 1) h on true
      where p_ids is null or b.id=any(p_ids)),'[]')) end into result from summary s;
  return result;
end;
$$;
revoke all on function public.eco_read_supplier_board(text,uuid[],uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.eco_read_supplier_board(text,uuid[],uuid,integer) to authenticated;
update eco_private.platform_versions set migration_head='20261204081500' where component='commercial-enquiries';
