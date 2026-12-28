-- Count documents first seen on this date, not differences between distinct
-- publication days. The first observation has no comparison baseline.
begin;
create or replace function public.record_fam_legal_publication_observation(p_date date,p_ids text[])
returns table(observed_count integer,new_count integer)
language plpgsql security invoker set search_path = ''
as $function$
declare ids text[]; seen_ids text[];
begin
  if p_date is null or p_date > (pg_catalog.now() at time zone 'Europe/Moscow')::date
     or p_date < (pg_catalog.now() at time zone 'Europe/Moscow')::date-14
     or p_ids is null or pg_catalog.cardinality(p_ids) not between 1 and 2000
     or exists (select 1 from pg_catalog.unnest(p_ids) x where x is null or x !~ '^[0-9]{16}$')
  then raise exception 'Invalid public observation' using errcode='22023'; end if;
  select pg_catalog.array_agg(distinct x order by x) into ids from pg_catalog.unnest(p_ids) x;
  if pg_catalog.cardinality(ids) <> pg_catalog.cardinality(p_ids) then
    raise exception 'Duplicate public document IDs' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_legal_publication_observations'));
  select pg_catalog.array_agg(distinct x order by x) into seen_ids
  from private.fam_legal_publication_observations o
  cross join lateral pg_catalog.unnest(o.document_ids) x where o.publication_date=p_date;
  insert into private.fam_legal_publication_observations(publication_date,document_ids,fingerprint)
  values(p_date,ids,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.array_to_string(ids,','),'UTF8')),'hex'))
  on conflict (publication_date,fingerprint) do nothing;
  return query select pg_catalog.cardinality(ids),case when seen_ids is null then null
    else (select pg_catalog.count(*)::integer from pg_catalog.unnest(ids) x where not (x=any(seen_ids))) end;
end;
$function$;
revoke all on function public.record_fam_legal_publication_observation(date,text[]) from public,anon,authenticated;
grant execute on function public.record_fam_legal_publication_observation(date,text[]) to service_role;
commit;
