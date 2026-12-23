-- Only a second, operator-configured Singapore group enables the choice.
-- Names never come from the browser. Deliveries retain their original snapshot.
alter table eco_private.whatsapp_routes add column msc_group_name text
  check (msc_group_name is null or (centre='singapore' and not may_connect
    and length(msc_group_name) between 1 and 256 and trim(msc_group_name)=msc_group_name
    and lower(msc_group_name)<>lower(group_name)));
alter table eco_private.commercial_enquiry_queue add column spc_destination text
  check (spc_destination is null or (centre='singapore' and spc_destination in ('private','msc')));

create or replace function eco_private.enqueue_whatsapp_delivery() returns trigger language plpgsql set search_path='' as $$
declare route eco_private.whatsapp_routes;
begin
  select * into route from eco_private.whatsapp_routes
   where centre=new.centre and owner_id=new.queued_by for share;
  if (route.msc_group_name is null)<>(new.spc_destination is null)
     or (new.spc_destination is not null and (route.enabled_at is null or route.enabled_at>new.queued_at)) then
    raise exception 'Check the SPC destination' using errcode='PT422';
  end if;
  if route.enabled_at<=new.queued_at then
    insert into eco_private.whatsapp_deliveries(enquiry_id,centre,owner_id,group_name,route_enabled_at)
    values(new.enquiry_id,route.centre,route.owner_id,
      case new.spc_destination when 'msc' then route.msc_group_name else route.group_name end,route.enabled_at);
  end if;
  return new;
end;$$;

-- Keep the existing authorization, idempotency, bundle and dispatch guards.
-- Abort on drift instead of applying a partial change to a live function.
do $migration$
declare patch record; definition text;
begin
  for patch in select * from (values
    ('public.eco_whatsapp_route()',
      $a$false)) order by r.centre$a$,
      $b$false)) || jsonb_strip_nulls(jsonb_build_object('mscGroupName',r.msc_group_name)) order by r.centre$b$,1),
    ('public.eco_get_commercial_enquiries(jsonb)',
      $a$return jsonb_build_object('items',items,'nextCursor',next_cursor);$a$,
      $b$return jsonb_build_object('items',items,'nextCursor',next_cursor)
       || case when scope='workbench' and requested_ids is null then coalesce((
         select jsonb_build_object('spcGroups',jsonb_build_object('private',r.group_name,'msc',r.msc_group_name))
         from eco_private.whatsapp_routes r where r.centre='singapore' and r.owner_id=actor.id
           and r.enabled_at is not null and r.msc_group_name is not null
       ),'{}'::jsonb) else '{}'::jsonb end;$b$,1),
    ('eco_private.commercial_summary(eco_private.commercial_enquiries)',
      $a$'queuedAt',q.queued_at)$a$,
      $b$'queuedAt',q.queued_at)
       ||jsonb_strip_nulls(jsonb_build_object('spcDestination',q.spc_destination))$b$,1),
    ('public.eco_mutate_commercial_enquiry(jsonb)',
      $a$commercial_validate((p_input-'workingText')$a$,
      $b$commercial_validate((p_input-'workingText'-'spcDestination')$b$,1),
    ('public.eco_mutate_commercial_enquiry(jsonb)',
      $a$elsif action='lost' then$a$,
      $b$  if p_input ? 'spcDestination' and (action<>'confirm' or v_port->>'countryCode' is distinct from 'SG'
        or coalesce(p_input->>'spcDestination','') not in ('msc','private')) then
        raise exception 'Invalid SPC destination' using errcode='22023';
      end if;
  elsif action='lost' then$b$,1),
    ('public.eco_mutate_commercial_enquiry(jsonb)',
      $a$commercial_enquiry_queue(enquiry_id,centre,queued_by) values(row.id,'singapore',actor.id)$a$,
      $b$commercial_enquiry_queue(enquiry_id,centre,queued_by,spc_destination)
    values(row.id,'singapore',actor.id,p_input->>'spcDestination')$b$,1),
    ('public.eco_mutate_commercial_enquiry(jsonb)',
      $a$r.group_name=delivery.group_name$a$,
      $b$delivery.group_name in (r.group_name,r.msc_group_name)$b$,2),
    ('public.eco_whatsapp_dispatch(text,text,uuid,uuid)',
      $a$r.group_name=job.group_name$a$,
      $b$job.group_name in (r.group_name,r.msc_group_name)$b$,1),
    ('public.eco_write_email_batch(jsonb)',
      $a$d.group_name=route.group_name and d.route_enabled_at=route.enabled_at$a$,
      $b$d.group_name=case p_input#>>'{items,0,spcDestination}' when 'msc' then route.msc_group_name else route.group_name end
   and d.route_enabled_at=route.enabled_at$b$,1),
    ('public.eco_sent_email_batch(jsonb)',
      $a$r.group_name=d.group_name$a$,
      $b$d.group_name in (r.group_name,r.msc_group_name)$b$,1),
    ('public.eco_sent_email_batch(jsonb)',
      $a$if operation='retry-batch' and cardinality(ids)>1 then$a$,
      $b$if operation='retry-batch' and cardinality(ids)>1 then
    if (select count(distinct group_name) from eco_private.whatsapp_deliveries where enquiry_id=any(ids))<>1 then
      raise exception 'Retry one SPC group at a time' using errcode='PT409';
    end if;$b$,1),
    ('public.eco_read_supplier_board(text,uuid[],uuid,integer)',
      $a$jsonb_build_object('group',r.group_name)$a$,
      $b$jsonb_build_object('group',coalesce(d.group_name,r.group_name))$b$,1),
    ('public.eco_read_supplier_board(text,uuid[],uuid,integer)',
      $a$d.enquiry_id is null or (d.owner_id=r.owner_id and d.group_name=r.group_name)$a$,
      $b$(d.enquiry_id is null and r.msc_group_name is null) or
         (d.owner_id=r.owner_id and d.group_name in (r.group_name,r.msc_group_name))$b$,2),
    ('public.eco_review_profile_change(uuid,text)',
      $a$and lower(group_name)=lower(r.new_value)$a$,
      $b$and lower(r.new_value) in (lower(group_name),lower(msc_group_name))$b$,1)
  ) as edits(signature,original,replacement,expected) loop
    definition:=pg_get_functiondef(patch.signature::regprocedure);
    if length(definition)-length(replace(definition,patch.original,''))<>length(patch.original)*patch.expected then
      raise exception 'Unexpected definition of %',patch.signature;
    end if;
    execute replace(definition,patch.original,patch.replacement);
  end loop;
end;$migration$;

update eco_private.platform_versions set migration_head='20261223094047'
 where component in ('commercial-enquiries','whatsapp-dispatch');
