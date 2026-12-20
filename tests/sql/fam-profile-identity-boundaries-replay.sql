-- Synthetic authorization assertions for the recovered profile RPC migration.
update public.profiles
set person_type='school_staff', staff_position='Synthetic teacher', staff_verification_status='pending'
where id in (
  '10000000-0000-4000-8000-000000000004',
  '10000000-0000-4000-8000-000000000007'
);

select has_function_privilege('authenticated','public.list_school_event_applicants()','EXECUTE')
   and not has_function_privilege('anon','public.list_school_event_applicants()','EXECUTE')
   and has_function_privilege('authenticated','public.list_pending_school_staff_verifications()','EXECUTE')
   and not has_function_privilege('anon','public.list_pending_school_staff_verifications()','EXECUTE')
   and has_function_privilege('authenticated','public.review_school_staff_verification(uuid,text)','EXECUTE')
   and not has_function_privilege('anon','public.review_school_staff_verification(uuid,text)','EXECUTE')
  as profile_rpcs_have_authenticated_only_execute \gset
\if :profile_rpcs_have_authenticated_only_execute
\else
  \echo 'profile RPC execute grants exceed the authenticated-only contract'
  \quit 1
\endif

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
set role authenticated;
select count(*)=1 and bool_and(registration_id='30000000-0000-4000-8000-000000000001'::uuid)
  as school_admin_lists_only_same_school_pending_applicants
from public.list_school_event_applicants() \gset
\if :school_admin_lists_only_same_school_pending_applicants
\else
  \echo 'school administrator saw an out-of-school or non-pending synthetic application'
  \quit 1
\endif
select count(*)=1 and bool_and(user_id='10000000-0000-4000-8000-000000000004'::uuid)
  as school_admin_lists_only_same_school_pending_staff
from public.list_pending_school_staff_verifications() \gset
\if :school_admin_lists_only_same_school_pending_staff
\else
  \echo 'school administrator saw an out-of-school or non-pending synthetic staff record'
  \quit 1
\endif
select public.review_school_staff_verification('10000000-0000-4000-8000-000000000004','approved')='approved'
  as same_school_admin_can_review_pending_staff \gset
\if :same_school_admin_can_review_pending_staff
\else
  \echo 'same-school pending staff review failed'
  \quit 1
\endif
do $$ begin
  perform public.review_school_staff_verification('10000000-0000-4000-8000-000000000007','approved');
  raise exception 'cross-school staff review unexpectedly succeeded';
exception when sqlstate 'P0002' then null;
end $$;
reset role;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',false);
set role authenticated;
select count(*)=1 and bool_and(registration_id='30000000-0000-4000-8000-000000000001'::uuid)
  as same_school_council_lists_only_same_school_pending_applicants
from public.list_school_event_applicants() \gset
\if :same_school_council_lists_only_same_school_pending_applicants
\else
  \echo 'same-school council member could not list only same-school pending applicants'
  \quit 1
\endif
do $$ begin
  perform * from public.list_pending_school_staff_verifications();
  raise exception 'council member unexpectedly listed staff verification records';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.review_school_staff_verification('10000000-0000-4000-8000-000000000004','rejected');
  raise exception 'council member unexpectedly reviewed staff verification';
exception when insufficient_privilege then null;
end $$;
reset role;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',false);
set role authenticated;
do $$ begin
  perform * from public.list_school_event_applicants();
  raise exception 'ordinary student unexpectedly listed applicant identities';
exception when insufficient_privilege then null;
end $$;
reset role;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000005',false);
set role authenticated;
select count(*)=1 and bool_and(registration_id='30000000-0000-4000-8000-000000000004'::uuid)
  as other_school_admin_is_scoped_to_own_school
from public.list_school_event_applicants() \gset
\if :other_school_admin_is_scoped_to_own_school
\else
  \echo 'another school administrator received out-of-school applicant records'
  \quit 1
\endif
reset role;

select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
set role authenticated;
do $$ begin
  perform public.review_school_staff_verification('10000000-0000-4000-8000-000000000004','approved');
  raise exception 'already reviewed staff record was unexpectedly accepted again';
exception when sqlstate 'P0002' then null;
end $$;
do $$ begin
  perform public.review_school_staff_verification('10000000-0000-4000-8000-000000000004','school_admin');
  raise exception 'invalid staff decision was unexpectedly accepted';
exception when sqlstate '22023' then null;
end $$;
reset role;

select 'synthetic profile identity boundary checks passed' as fam_profile_identity_test_result;
