\set ON_ERROR_STOP on
grant execute on function public.list_school_event_applicants() to authenticated;
do $$ begin
  if has_function_privilege('anon','public.list_school_event_applicants()','EXECUTE') then
    raise exception 'anon unexpectedly has function execute';
  end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $$ declare v_count integer; v_only_expected boolean; v_position_hidden boolean; begin
  select count(*), bool_and(event_id = '30000000-0000-4000-8000-000000000001'::uuid),
         bool_and(applicant_staff_position is null)
    into v_count,v_only_expected,v_position_hidden from public.list_school_event_applicants();
  if v_count <> 2 or v_only_expected is not true then
    raise exception 'council member saw registrations outside own event';
  end if;
  if v_position_hidden is not true then
    raise exception 'council member received staff position data';
  end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$ declare v_count integer; v_staff_positions integer; begin
  select count(*), count(*) filter (where applicant_staff_position = 'Учитель биологии')
    into v_count,v_staff_positions from public.list_school_event_applicants();
  if v_count <> 3 then raise exception 'school admin lost same-school applicant coverage'; end if;
  if v_staff_positions <> 1 then raise exception 'school admin lost staff position details'; end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',false);
do $$ begin
  begin
    perform * from public.list_school_event_applicants();
    raise exception 'ordinary student unexpectedly received applicant data';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'FAM_COUNCIL_APPLICANT_SCOPE_REPLAY_OK' as result;
