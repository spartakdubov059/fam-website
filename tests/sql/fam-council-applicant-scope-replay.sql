\set ON_ERROR_STOP on
grant execute on function public.list_school_event_applicants() to authenticated;
grant execute on function public.list_school_event_applicants_page(timestamptz,uuid,integer) to authenticated;
do $$ begin
  if has_function_privilege('anon','public.list_school_event_applicants()','EXECUTE')
     or has_function_privilege('anon','public.list_school_event_applicants_page(timestamptz,uuid,integer)','EXECUTE') then
    raise exception 'anon unexpectedly has function execute';
  end if;
end $$;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    perform * from public.list_school_event_applicants_page(null,'40000000-0000-4000-8000-000000000001'::uuid,1);
    raise exception 'partial cursor unexpectedly accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform * from public.list_school_event_applicants_page(null,null,51);
    raise exception 'oversized page unexpectedly accepted';
  exception when invalid_parameter_value then null;
  end;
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

create temp table council_applicant_page_1 as
select * from public.list_school_event_applicants_page(null, null, 1);
do $$ declare v_count integer; v_is_own_event boolean; v_position_hidden boolean; begin
  select count(*), bool_and(event_id = '30000000-0000-4000-8000-000000000001'::uuid),
         bool_and(applicant_staff_position is null)
    into v_count,v_is_own_event,v_position_hidden from council_applicant_page_1;
  if v_count <> 1 or v_is_own_event is not true or v_position_hidden is not true then
    raise exception 'council first page violated event or field scope';
  end if;
end $$;
select created_at as council_after_created_at, registration_id as council_after_id
from council_applicant_page_1 limit 1 \gset
create temp table council_applicant_page_2 as
select * from public.list_school_event_applicants_page(
  :'council_after_created_at'::timestamptz, :'council_after_id'::uuid, 1
);
do $$ declare v_count integer; v_is_own_event boolean; v_position_hidden boolean; begin
  select count(*), bool_and(event_id = '30000000-0000-4000-8000-000000000001'::uuid),
         bool_and(applicant_staff_position is null)
    into v_count,v_is_own_event,v_position_hidden from council_applicant_page_2;
  if v_count <> 1 or v_is_own_event is not true or v_position_hidden is not true then
    raise exception 'council cursor did not return the next scoped page';
  end if;
  if exists (
    select 1 from council_applicant_page_1 a join council_applicant_page_2 b using (registration_id)
  ) then raise exception 'council cursor duplicated an applicant'; end if;
  if not exists (
    select 1 from council_applicant_page_1 a cross join council_applicant_page_2 b
    where (b.created_at,b.registration_id) < (a.created_at,a.registration_id)
      and b.created_at = a.created_at
      and b.registration_id < a.registration_id
  ) then raise exception 'council cursor did not use registration ID to order equal timestamps'; end if;
end $$;
select created_at as council_after2_created_at, registration_id as council_after2_id
from council_applicant_page_2 limit 1 \gset
create temp table council_applicant_page_3 as
select * from public.list_school_event_applicants_page(
  :'council_after2_created_at'::timestamptz, :'council_after2_id'::uuid, 1
);
do $$ begin
  if exists (select 1 from council_applicant_page_3) then
    raise exception 'council pagination returned a duplicate third row';
  end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
do $$ declare v_count integer; v_staff_positions integer; begin
  select count(*), count(*) filter (where applicant_staff_position = 'Учитель биологии')
    into v_count,v_staff_positions from public.list_school_event_applicants();
  if v_count <> 3 then raise exception 'school admin lost same-school applicant coverage'; end if;
  if v_staff_positions <> 1 then raise exception 'school admin lost staff position details'; end if;
end $$;

create temp table admin_applicant_page_1 as
select * from public.list_school_event_applicants_page(null, null, 2);
do $$ declare v_count integer; v_staff_positions integer; begin
  select count(*), count(*) filter (where applicant_staff_position = 'Учитель биологии')
    into v_count,v_staff_positions from admin_applicant_page_1;
  if v_count <> 2 or v_staff_positions <> 1 then
    raise exception 'admin first page lost same-school staff details';
  end if;
end $$;
select created_at as admin_after_created_at, registration_id as admin_after_id
from admin_applicant_page_1 order by created_at asc, registration_id asc limit 1 \gset
create temp table admin_applicant_page_2 as
select * from public.list_school_event_applicants_page(
  :'admin_after_created_at'::timestamptz, :'admin_after_id'::uuid, 2
);
do $$ declare v_count integer; begin
  select count(*) into v_count from admin_applicant_page_2;
  if v_count <> 1 then raise exception 'admin cursor did not return the remaining same-school row'; end if;
end $$;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',false);
do $$ begin
  begin
    perform * from public.list_school_event_applicants();
    raise exception 'ordinary student unexpectedly received applicant data';
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.list_school_event_applicants_page(null,null,1);
    raise exception 'ordinary student unexpectedly received paginated applicant data';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'FAM_COUNCIL_APPLICANT_SCOPE_REPLAY_OK' as result;
