-- Require a complete enquiry for new outbound actions. Preserve drafts and old deliveries.
alter table eco_private.commercial_enquiry_history drop constraint commercial_enquiry_history_action_check,
  add check(action in ('save','confirm','amend','reoffer','postpone','cancel','lost','retry-delivery','confirm-not-sent'));

create or replace function eco_private.commercial_validate(p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare s jsonb:=p->'source';r jsonb:=p->'reviewed';item jsonb;port jsonb;k text;q text;parts text[];low numeric;high numeric;
begin
 perform eco_private.commercial_keys(p,array['dataMode','requestId','id','expectedRevision','action','source','reviewed']);
 perform eco_private.inbox_live(p);perform eco_private.inbox_uuid(p,'id');perform eco_private.inbox_uuid(p,'requestId');
 if octet_length(p::text)>131072 or jsonb_typeof(p->'expectedRevision') is distinct from 'number' or p->>'expectedRevision' !~ '^(0|[1-9][0-9]{0,9})$' or (p->>'expectedRevision')::numeric>2147483646 or jsonb_typeof(p->'action') is distinct from 'string' or p->>'action' not in ('save','confirm') then raise exception 'Invalid enquiry operation' using errcode='22023';end if;
 perform eco_private.commercial_keys(s,array['rawText','parsed','parserVersion','inboxId']);
 perform eco_private.commercial_text(s,'rawText',20000);
 if s->'inboxId'<>'null'::jsonb then perform eco_private.inbox_uuid(s,'inboxId');end if;
 if s->'parserVersion'<>'null'::jsonb then perform eco_private.commercial_text(s,'parserVersion',128,1);end if;
 if s->'parsed'<>'null'::jsonb then
  perform eco_private.parser_check_snapshot(s->'parsed');
  perform eco_private.commercial_text(s->'parsed','standardText',20000);
  foreach k in array array['vessel','imo','buyerText','portText','eta','hsfo','vlsfo','lsmgo','remarks'] loop
   perform eco_private.commercial_text(s#>'{parsed,fields}',k,case when k='remarks' then 3000 else 500 end);
  end loop;
  for item in select value from jsonb_array_elements(s#>'{parsed,warnings}') loop perform eco_private.commercial_text(jsonb_build_object('text',item),'text',2000);end loop;
 end if;
 perform eco_private.commercial_keys(r,array['vessel','imo','eta','portId','buyerText','buyerId','products','remarks','rmk','viscosity','formattedText','warnings']);
 perform eco_private.commercial_text(r,'vessel',500);perform eco_private.commercial_text(r,'imo',50);perform eco_private.commercial_text(r,'eta',500);
 perform eco_private.commercial_text(r,'remarks',3000);perform eco_private.commercial_text(r,'formattedText',20000);
 if r->'buyerId'<>'null'::jsonb then raise exception 'Buyer master is not connected' using errcode='22023';end if;
 if r->'buyerText'<>'null'::jsonb then perform eco_private.commercial_text(r,'buyerText',500);end if;
 if r->'portId'<>'null'::jsonb then
  port:=eco_private.supplier_port(eco_private.commercial_text(r,'portId',100,1));
  if port is null then raise exception 'Unknown canonical port' using errcode='22023';end if;
 end if;
 if jsonb_typeof(r->'rmk') is distinct from 'boolean' or jsonb_typeof(r->'viscosity') is distinct from 'array' or jsonb_typeof(r->'products') is distinct from 'array' or jsonb_typeof(r->'warnings') is distinct from 'array' then raise exception 'Invalid enquiry fields' using errcode='22023';end if;
 if jsonb_array_length(r->'viscosity')>4 or jsonb_array_length(r->'warnings')>100 or jsonb_array_length(r->'products')>3 then raise exception 'Invalid enquiry arrays' using errcode='22023';end if;
 for item in select value from jsonb_array_elements(r->'viscosity') loop
  if jsonb_typeof(item)<>'string' or item#>>'{}' not in ('80cst min','80cst max','120cst max','180cst max') then raise exception 'Invalid viscosity' using errcode='22023';end if;
 end loop;
 if (select count(*)<>count(distinct value) from jsonb_array_elements(r->'viscosity')) then raise exception 'Duplicate viscosity' using errcode='22023';end if;
 for item in select value from jsonb_array_elements(r->'warnings') loop perform eco_private.commercial_text(jsonb_build_object('text',item),'text',2000);end loop;
 for item in select value from jsonb_array_elements(r->'products') loop
  perform eco_private.commercial_keys(item,array['grade','quantityText']);
  if eco_private.commercial_text(item,'grade',10,1) not in ('HSFO','VLSFO','LSMGO') then raise exception 'Invalid grade' using errcode='22023';end if;
  -- Match JavaScript trim/\s for validation; retain the exact submitted quantity text.
  q:=trim(translate(eco_private.commercial_text(item,'quantityText',100),U&'\0009\000A\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF',repeat(' ',23)));
  if p->>'action'='confirm' then
   parts:=regexp_match(translate(q,'–—−','---'),'^((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)(?:[[:space:]]*(?:-|~|to|/)[[:space:]]*((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?))?[[:space:]]*(?:MT|MTS|metric[[:space:]]+tonnes?)?$','i');
   if parts is null then raise exception 'Invalid quantity' using errcode='22023';end if;
   low:=replace(parts[1],',','')::numeric;high:=coalesce(replace(parts[2],',','')::numeric,low);
   if low<=0 or high<low or high>1000000 then raise exception 'Invalid quantity' using errcode='22023';end if;
  end if;
 end loop;
 if (select count(*)<>count(distinct value->>'grade') from jsonb_array_elements(r->'products')) then raise exception 'Duplicate grade' using errcode='22023';end if;
 if p->>'action'='confirm' then
  if r->>'imo' !~ '^[0-9]{7}$' then raise exception 'Enter a seven-digit IMO before sending' using errcode='22023';end if;
  if port is null or r->>'vessel' !~ '[^[:space:]]' or r->>'eta' !~ '[^[:space:]]' or r->>'formattedText' !~ '[^[:space:]]' or jsonb_array_length(r->'products')=0 then raise exception 'Complete the enquiry before confirmation' using errcode='22023';end if;
 end if;
 return port;
end;$$;

create or replace function public.eco_mutate_commercial_enquiry(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor eco_private.users;
  row eco_private.commercial_enquiries;
  prior eco_private.commercial_enquiry_mutations;
  delivery eco_private.whatsapp_deliveries;
  eid uuid;
  rid uuid;
  expected integer;
  inbox uuid;
  action text;
  edits boolean;
  working text;
  v_port jsonb;
  previous_review jsonb;
  next_disposition text;
  result jsonb;
  details jsonb;
begin
  actor:=eco_private.admin_writable_member();
  perform eco_private.inbox_live(p_input);
  eid:=eco_private.inbox_uuid(p_input,'id');
  rid:=eco_private.inbox_uuid(p_input,'requestId');
  action:=p_input->>'action';
  if jsonb_typeof(p_input->'action') is distinct from 'string'
    or action not in ('save','confirm','amend','reoffer','postpone','cancel','lost','retry-delivery','confirm-not-sent')
    or jsonb_typeof(p_input->'expectedRevision') is distinct from 'number'
    or p_input->>'expectedRevision' !~ '^(0|[1-9][0-9]{0,9})$'
    or (p_input->>'expectedRevision')::numeric>2147483646
    or octet_length(p_input::text)>131072 then
    raise exception 'Invalid enquiry operation' using errcode='22023';
  end if;
  expected:=(p_input->>'expectedRevision')::integer;
  edits:=action in ('save','confirm','amend','reoffer');
  if edits then
    if p_input ? 'workingText' then working:=eco_private.commercial_text(p_input,'workingText',20000);end if;
    v_port:=eco_private.commercial_validate((p_input-'workingText')
      ||jsonb_build_object('action',case when action='save' then 'save' else 'confirm' end));
  elsif action='lost' then
    perform eco_private.commercial_keys(p_input,array['dataMode','id','requestId','expectedRevision','action','lostReason']);
    if eco_private.commercial_text(p_input,'lostReason',160,1) not in (
      'MINIMUM MARGIN','CREDIT OR PAYMENT TERMS','COVERAGE (SUPPLIER NOT COVERED)',
      'COVERAGE (LIMITED BY CUSTOMER)','NOT TIMELY OFFERED','DOUBLE TRADING','T&C','UNKNOWN') then
      raise exception 'Choose a buyer lost reason' using errcode='22023';
    end if;
  else
    perform eco_private.commercial_keys(p_input,array['dataMode','id','requestId','expectedRevision','action']);
  end if;
  select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
  if found then
    if prior.input<>p_input then raise exception 'Request payload conflict' using errcode='PT409';end if;
    return prior.result;
  end if;

  select * into row from eco_private.commercial_enquiries where id=eid for update;
  if found then
    if row.owner_id<>actor.id then raise exception 'Record not found' using errcode='PT404';end if;
    if action in ('retry-delivery','confirm-not-sent') and row.revision<>expected then
      -- A simultaneous delivery decision may have committed while this request waited for the row.
      select * into prior from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid;
      if found and prior.input=p_input then return prior.result; end if;
    end if;
    if row.revision<>expected or row.disposition in ('lost','cancelled') then
      raise exception 'Enquiry revision conflict' using errcode='PT409';
    end if;
    if edits and row.source<>p_input->'source' then
      raise exception 'Original enquiry source cannot change' using errcode='PT409';
    end if;
    previous_review:=row.reviewed;
    next_disposition:=row.disposition;
    if action in ('save','confirm') then
      if row.status<>'draft' then raise exception 'Enquiry revision conflict' using errcode='PT409';end if;
    else
      if action<>'cancel' and (row.status<>'confirmed' or row.port->>'countryCode' is distinct from 'SG')
        or action in ('amend','lost','postpone','retry-delivery','confirm-not-sent') and row.disposition<>'open'
        or action='reoffer' and row.disposition<>'postponed'
        or exists(select 1 from eco_private.fixture_bookings where enquiry_id=row.id) then
        raise exception 'This enquiry action is no longer available' using errcode='PT409';
      end if;
      if action in ('amend','reoffer') and v_port->>'countryCode' is distinct from 'SG' then
        raise exception 'Choose Singapore for an SPC enquiry' using errcode='22023';
      end if;
      select * into delivery from eco_private.whatsapp_deliveries where enquiry_id=row.id for update;
      if delivery.status='sending' then
        raise exception 'Wait for the WhatsApp delivery to finish' using errcode='PT409';
      end if;
      if action='retry-delivery' then
        if delivery.status is distinct from 'failed_before_send' then
          raise exception 'Only a delivery that failed before sending can be retried' using errcode='PT409';
        end if;
        perform eco_private.commercial_validate((p_input-'action') ||
          jsonb_build_object('action','confirm','source',row.source,'reviewed',row.reviewed));
        perform 1 from eco_private.whatsapp_routes r where r.centre=delivery.centre and r.owner_id=actor.id
          and r.group_name=delivery.group_name and r.enabled_at=delivery.route_enabled_at for share;
        if not found then raise exception 'The original WhatsApp route has changed' using errcode='PT409'; end if;
        update eco_private.whatsapp_deliveries set status='queued',attempts=0,claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id;
      elsif action='confirm-not-sent' then
        if delivery.status is distinct from 'manual_review' then
          raise exception 'This delivery no longer requires review' using errcode='PT409';
        end if;
        -- The buyer checked the original group. Record their decision without requeueing.
        update eco_private.whatsapp_deliveries set status='failed_before_send',claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id;
      elsif action in ('amend','reoffer') then
        if delivery.status='manual_review' then
          raise exception 'Review the previous WhatsApp delivery before sending again' using errcode='PT409';
        end if;
        if action='amend' and previous_review=p_input->'reviewed'
          and coalesce(working,row.working_text,row.source->>'rawText')=coalesce(row.working_text,row.source->>'rawText') then
          raise exception 'Change the enquiry before sending an amendment' using errcode='22023';
        end if;
        if delivery.status='failed_before_send' then
          perform 1 from eco_private.whatsapp_routes r where r.centre=delivery.centre and r.owner_id=actor.id
            and r.group_name=delivery.group_name and r.enabled_at=delivery.route_enabled_at for share;
          if not found then raise exception 'The original WhatsApp route has changed' using errcode='PT409'; end if;
        end if;
        update eco_private.whatsapp_deliveries set
          event=case when status='sent' or event<>'created' then action else 'created' end,
          status='queued',attempts=0,claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id;
        next_disposition:='open';
      else
        next_disposition:=case action when 'cancel' then 'cancelled' when 'postpone' then 'postponed' else 'lost' end;
        update eco_private.whatsapp_deliveries set status='withdrawn',claim_token=null,lease_until=null,updated_at=clock_timestamp()
          where enquiry_id=row.id and status in ('queued','claimed','failed_before_send');
      end if;
    end if;

    update eco_private.commercial_enquiries set
      reviewed=case when edits then p_input->'reviewed' else reviewed end,
      port=case when edits then v_port else port end,
      working_text=coalesce(working,working_text), revision=revision+1,
      status=case when action='confirm' then 'confirmed' else status end,
      updated_at=clock_timestamp(), confirmed_at=case when action='confirm' then clock_timestamp() else confirmed_at end,
      disposition=next_disposition, lost_reason=case when action='lost' then p_input->>'lostReason' end
      where id=eid returning * into row;
  else
    if expected<>0 or action not in ('save','confirm') then
      raise exception 'Enquiry revision conflict' using errcode='PT409';
    end if;
    inbox:=(p_input#>>'{source,inboxId}')::uuid;
    if inbox is not null then
      if not exists(select 1 from eco_private.inbox_messages where id=inbox and owner_id=actor.id and status='accepted'
        and raw_text=p_input#>>'{source,rawText}') then
        raise exception 'Owned inbox source required' using errcode='42501';
      end if;
      if exists(select 1 from eco_private.commercial_enquiries where inbox_id=inbox) then
        raise exception 'Inbox enquiry already exists' using errcode='PT409';
      end if;
    end if;
    insert into eco_private.commercial_enquiries(id,owner_id,owner_name,revision,status,source,reviewed,inbox_id,port,working_text,confirmed_at)
      values(eid,actor.id,actor.display_name,1,case when action='confirm' then 'confirmed' else 'draft' end,
        p_input->'source',p_input->'reviewed',inbox,v_port,working,case when action='confirm' then clock_timestamp() end)
      returning * into row;
  end if;
  if action='confirm' and row.port->>'countryCode'='SG' then
    insert into eco_private.commercial_enquiry_queue(enquiry_id,centre,queued_by) values(row.id,'singapore',actor.id);
  end if;

  details:=jsonb_build_object('revision',row.revision,'status',row.status,'portId',row.port->'id',
    'queued',row.status='confirmed' and coalesce(row.port->>'countryCode'='SG',false))||
    case when action in ('save','confirm') then '{}'::jsonb else jsonb_strip_nulls(jsonb_build_object(
      'outcome',row.disposition,'lostReason',row.lost_reason,'previousDelivery',delivery.status,'previousEvent',delivery.event)) end;
  insert into eco_private.commercial_enquiry_history(enquiry_id,actor_id,session_id,revision,action,details)
    values(row.id,actor.id,(auth.jwt()->>'session_id')::uuid,row.revision,action,details||
      case when action in ('amend','reoffer') then jsonb_build_object('previousReview',previous_review) else '{}'::jsonb end);
  insert into eco_private.administration_events(actor_id,actor_name,target_id,action,details)
    values(actor.id,actor.display_name,row.id,case action when 'save' then 'commercial-enquiry-saved'
      when 'confirm' then 'commercial-enquiry-confirmed' else 'commercial-enquiry-'||action end,details-'lostReason');
  result:=jsonb_build_object('requestId',rid,'item',eco_private.commercial_detail(row));
  insert into eco_private.commercial_enquiry_mutations(actor_id,request_id,enquiry_id,input,result) values(actor.id,rid,row.id,p_input,result);
  return result;
end;
$$;

update eco_private.platform_versions set migration_head='20261204064906'
  where component in ('commercial-enquiries','whatsapp-dispatch');
