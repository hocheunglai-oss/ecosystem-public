create or replace function eco_private.whatsapp_special_terms(remarks text) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(option order by position),'[]'::jsonb)
  from unnest(array['RMK500','MGO S0.5% MAX','COQ REQUIRED','30D QUALITY TIME BAR','BIMCO TERMS']) with ordinality as terms(option,position)
  where exists(select 1 from regexp_split_to_table(upper(remarks),'[/\n]') as remark where trim(remark)=option);
$$;
revoke all on function eco_private.whatsapp_special_terms(text) from public,anon,authenticated,service_role;

update eco_private.platform_versions set migration_head='20261231051300' where component='whatsapp-dispatch';
