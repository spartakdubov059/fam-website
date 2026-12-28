begin;
do $test$
declare d date := (pg_catalog.now() at time zone 'Europe/Moscow')::date-2;
  a record; b record; c record; e record; f record; large record; ids text[];
begin
  if has_function_privilege('authenticated','public.record_fam_legal_publication_observation(date,text[])','execute')
     or has_function_privilege('anon','public.record_fam_legal_publication_observation(date,text[])','execute')
     or has_function_privilege('authenticated','public.list_fam_legal_observation_dates(date,date)','execute')
     or has_function_privilege('anon','public.list_fam_legal_observation_dates(date,date)','execute')
     or has_table_privilege('service_role','private.fam_legal_publication_observations','update') then
    raise exception 'Legal archive privileges unsafe';
  end if;
  select * into a from public.record_fam_legal_publication_observation(d,array['0001202612160001']);
  select * into b from public.record_fam_legal_publication_observation(d+1,array['0001202612160001','0001202612170001']);
  select * into c from public.record_fam_legal_publication_observation(d+1,array['0001202612170001','0001202612160001']);
  select * into e from public.record_fam_legal_publication_observation(d+1,array['0001202612170001','0001202612170002']);
  select * into f from public.record_fam_legal_publication_observation(d+1,array['0001202612160001']);
  if a.observed_count <> 1 or a.new_count is not null or b.new_count is not null or c.new_count is distinct from 0
     or e.new_count is distinct from 1 or f.new_count is distinct from 0
     or (select count(*) from private.fam_legal_publication_observations) <> 4 then
    raise exception 'Legal observation archive mismatch';
  end if;
  if (select count(*) from public.list_fam_legal_observation_dates(d,d+1)) <> 2
     or (select count(*) from public.list_fam_legal_observation_dates(d-1,d-1)) <> 0 then
    raise exception 'Legal observation date lookup mismatch';
  end if;
  begin
    perform public.list_fam_legal_observation_dates(d-8,d);
    raise exception 'Invalid date range accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.record_fam_legal_publication_observation(d,array['invalid']);
    raise exception 'Invalid document ID accepted';
  exception when invalid_parameter_value then null; end;
  select array_agg('0001' || to_char(d,'YYYYMMDD') || lpad(i::text,4,'0') order by i)
    into ids from generate_series(1,2000) i;
  select * into large from public.record_fam_legal_publication_observation(d,ids);
  if large.observed_count <> 2000 then raise exception 'Large legal archive mismatch'; end if;
  begin
    perform public.record_fam_legal_publication_observation(d,ids || array['0001202612172001']);
    raise exception 'Oversized legal archive accepted';
  exception when invalid_parameter_value then null; end;
end;
$test$;
rollback;
