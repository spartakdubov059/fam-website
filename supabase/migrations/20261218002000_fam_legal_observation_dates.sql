-- Read only the dates of recorded public observations for bounded recovery.
begin;
create function public.list_fam_legal_observation_dates(p_from date, p_to date)
returns table(publication_date date)
language plpgsql security invoker set search_path = ''
as $function$
declare today date := (pg_catalog.now() at time zone 'Europe/Moscow')::date;
begin
  if p_from is null or p_to is null or p_from > p_to or p_to >= today
     or p_from < today - 7 or p_to - p_from > 6 then
    raise exception 'Invalid observation range' using errcode = '22023';
  end if;
  return query select distinct o.publication_date from private.fam_legal_publication_observations o
    where o.publication_date between p_from and p_to order by o.publication_date;
end;
$function$;
revoke all on function public.list_fam_legal_observation_dates(date,date) from public,anon,authenticated;
grant execute on function public.list_fam_legal_observation_dates(date,date) to service_role;
commit;
