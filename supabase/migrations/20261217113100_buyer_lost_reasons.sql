-- Only the buyer trader decides LOST in the live enquiry workflow. Historic
-- losses retain their submitted label even when the directory is edited.
create table eco_private.buyer_loss_settings (
 singleton boolean primary key default true check(singleton),
 revision integer not null default 1,
 reasons jsonb not null
);
alter table eco_private.buyer_loss_settings enable row level security;
revoke all on eco_private.buyer_loss_settings from public,anon,authenticated,service_role;
insert into eco_private.buyer_loss_settings(reasons)
 select jsonb_agg(jsonb_build_object('id','buyer-'||pos,'label',label,'active',true) order by pos)
 from unnest(array[
      'MINIMUM MARGIN','CREDIT OR PAYMENT TERMS','COVERAGE (SUPPLIER NOT COVERED)',
      'COVERAGE (LIMITED BY CUSTOMER)','NOT TIMELY OFFERED','DOUBLE TRADING','T&C','UNKNOWN']) with ordinality as defaults(label,pos);

create function public.eco_buyer_loss_reasons() returns jsonb
language plpgsql security definer set search_path='' as $$
declare member eco_private.users; settings eco_private.buyer_loss_settings;
begin
 member:=eco_private.current_member();
 select * into strict settings from eco_private.buyer_loss_settings;
 return jsonb_build_object('revision',settings.revision,'reasons',case when eco_private.admin_can_read_all(member)
  then settings.reasons else jsonb_path_query_array(settings.reasons,'$[*] ? (@.active == true)') end);
end;$$;
create function public.eco_save_buyer_loss_reasons(p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor eco_private.users; choices jsonb:=p_input->'reasons'; next_revision integer;
begin
 actor:=eco_private.admin_writable_member();
 if not actor.is_admin then raise exception 'Forbidden' using errcode='42501';end if;
 perform eco_private.admin_check_keys(p_input,array['revision','reasons']);
 if jsonb_typeof(choices) is distinct from 'array' or jsonb_array_length(choices) not between 1 and 100
   or jsonb_typeof(p_input->'revision') is distinct from 'number'
   or exists(select from jsonb_array_elements(choices) r where jsonb_typeof(r) is distinct from 'object'
     or jsonb_typeof(r->'active') is distinct from 'boolean' or jsonb_typeof(r->'label') is distinct from 'string'
     or jsonb_typeof(r->'id') is distinct from 'string' or r->>'id' !~ '^[a-zA-Z0-9_-]{1,100}$'
     or length(trim(r->>'label')) not between 1 and 160 or trim(r->>'label')<>r->>'label' or r->>'label' ~ '[[:cntrl:]]'
     or r-array['id','label','active']<>'{}')
   or not exists(select from jsonb_array_elements(choices) r where r->'active'='true')
   or (select count(*)<>count(distinct lower(r->>'label')) or count(*)<>count(distinct r->>'id') from jsonb_array_elements(choices) r)
   then raise exception 'Invalid buyer lost reasons' using errcode='22023'; end if;
 update eco_private.buyer_loss_settings set reasons=choices,revision=revision+1
 where revision::text=p_input->>'revision' returning revision into next_revision;
 if not found then raise exception 'Reasons changed' using errcode='PT409';end if;
 insert into eco_private.administration_events(actor_id,actor_name,action,details)
 values(actor.id,actor.display_name,'buyer-lost-reasons-updated',jsonb_build_object('revision',next_revision,'count',jsonb_array_length(choices)));
 return public.eco_buyer_loss_reasons();
end;$$;
revoke all on function public.eco_buyer_loss_reasons(),public.eco_save_buyer_loss_reasons(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.eco_buyer_loss_reasons(),public.eco_save_buyer_loss_reasons(jsonb) to authenticated;

-- Replace the pinned literal check only, retaining every later change to dispatch.
-- A replay of an accepted request remains idempotent after a reason is retired.
do $migration$
declare original text:=pg_get_functiondef('public.eco_mutate_commercial_enquiry(jsonb)'::regprocedure);
 pinned text:=$old$    if eco_private.commercial_text(p_input,'lostReason',160,1) not in (
      'MINIMUM MARGIN','CREDIT OR PAYMENT TERMS','COVERAGE (SUPPLIER NOT COVERED)',
      'COVERAGE (LIMITED BY CUSTOMER)','NOT TIMELY OFFERED','DOUBLE TRADING','T&C','UNKNOWN') then
      raise exception 'Choose a buyer lost reason' using errcode='22023';
    end if;
$old$;
 replacement text:=$new$    if not exists(select from eco_private.buyer_loss_settings s,jsonb_array_elements(s.reasons) r
        where r->'active'='true' and r->>'label'=eco_private.commercial_text(p_input,'lostReason',160,1))
       and not exists(select from eco_private.commercial_enquiry_mutations where actor_id=actor.id and request_id=rid and input=p_input) then
      raise exception 'Choose a buyer lost reason' using errcode='22023';
    end if;
$new$;
begin
 if strpos(original,pinned)=0 then raise exception 'Unexpected buyer decision definition';end if;
 execute replace(original,pinned,replacement);
end;$migration$;

update eco_private.platform_versions set migration_head='20261217113100' where component='administration';
