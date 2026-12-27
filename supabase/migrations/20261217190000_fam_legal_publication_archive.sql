-- Append-only public document IDs, never document text or legal conclusions.
begin;
create table private.fam_legal_publication_observations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  publication_date date not null,
  document_ids text[] not null,
  fingerprint text not null,
  observed_at timestamptz not null default pg_catalog.now(),
  unique (publication_date, fingerprint)
);
alter table private.fam_legal_publication_observations enable row level security;
alter table private.fam_legal_publication_observations force row level security;
revoke all on private.fam_legal_publication_observations from public,anon,authenticated,service_role;
grant select,insert on private.fam_legal_publication_observations to service_role;

create function public.record_fam_legal_publication_observation(p_date date,p_ids text[])
returns table(observed_count integer,new_count integer)
language plpgsql security invoker set search_path = ''
as $function$
declare ids text[]; previous_ids text[]; previous_date date;
begin
  if p_date is null or p_date > (pg_catalog.now() at time zone 'Europe/Moscow')::date
     or p_date < (pg_catalog.now() at time zone 'Europe/Moscow')::date-14
     or p_ids is null or pg_catalog.cardinality(p_ids) not between 1 and 50
     or exists (select 1 from pg_catalog.unnest(p_ids) x where x is null or x !~ '^[0-9]{16}$')
  then raise exception 'Invalid public observation' using errcode='22023'; end if;
  select pg_catalog.array_agg(distinct x order by x) into ids from pg_catalog.unnest(p_ids) x;
  if pg_catalog.cardinality(ids) <> pg_catalog.cardinality(p_ids) then
    raise exception 'Duplicate public document IDs' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_legal_publication_observations'));
  insert into private.fam_legal_publication_observations(publication_date,document_ids,fingerprint)
  values(p_date,ids,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.array_to_string(ids,','),'UTF8')),'hex'))
  on conflict (publication_date,fingerprint) do nothing;
  select o.publication_date,o.document_ids into previous_date,previous_ids
  from private.fam_legal_publication_observations o where o.publication_date < p_date
  order by o.publication_date desc,o.observed_at desc,o.id desc limit 1;
  return query select pg_catalog.cardinality(ids),case when previous_date is null then null
    else (select pg_catalog.count(*)::integer from pg_catalog.unnest(ids) x where not (x=any(previous_ids))) end;
end;
$function$;
revoke all on function public.record_fam_legal_publication_observation(date,text[]) from public,anon,authenticated;
grant execute on function public.record_fam_legal_publication_observation(date,text[]) to service_role;
commit;
