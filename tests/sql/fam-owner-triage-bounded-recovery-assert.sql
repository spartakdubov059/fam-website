-- Synthetic queue only. Roll back all fixtures and lease transitions.
begin;
insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
select pg_catalog.gen_random_uuid(),'11111111-1111-4111-8111-111111111111',
  pg_catalog.gen_random_uuid(),'FAM_CURRENT','Synthetic bounded recovery request'
from pg_catalog.generate_series(1,26);
update private.fam_owner_request_triage t
set status='claimed',claimed_by='fam-agent-worker-v1',lease_token=pg_catalog.gen_random_uuid(),
    claimed_at=now()-interval '2 minutes',lease_expires_at=now()-interval '1 minute',
    attempt_count=2,finished_at=null
from private.fam_owner_requests r where r.id=t.request_id
  and r.request_text='Synthetic bounded recovery request';
select set_config('request.jwt.claim.role','service_role',true);
select count(*) from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120);
do $test$
begin
  if (select count(*) from private.fam_owner_request_triage t join private.fam_owner_requests r on r.id=t.request_id
      where r.request_text='Synthetic bounded recovery request' and t.status='failed'
        and t.result_code='attempts_exhausted' and t.lease_token is null) <> 25 then
    raise exception 'Recovery did not stop at the bounded batch';
  end if;
  if (select count(*) from private.fam_owner_request_triage t join private.fam_owner_requests r on r.id=t.request_id
      where r.request_text='Synthetic bounded recovery request' and t.status='claimed'
        and t.lease_expires_at<=now()) <> 1 then
    raise exception 'Remaining expired lease missing';
  end if;
  if (select count(*) from private.fam_owner_request_triage_events e join private.fam_owner_requests r on r.id=e.request_id
      where r.request_text='Synthetic bounded recovery request' and e.event_type='failed' and e.attempt_number=2) <> 25 then
    raise exception 'Recovery audit incomplete';
  end if;
end;
$test$;
-- The next poll drains the remainder without issuing a third lease.
select count(*) as newly_claimed from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
do $test$
begin
  if (select count(*) from private.fam_owner_request_triage t join private.fam_owner_requests r on r.id=t.request_id
      where r.request_text='Synthetic bounded recovery request' and t.status='failed'
        and t.attempt_count=2 and t.lease_token is null) <> 26 then
    raise exception 'Exhausted leases were not all stopped';
  end if;
end;
$test$;
-- A recoverable first lease is reclaimed once with a new token.
insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
values ('a3000000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111',
  pg_catalog.gen_random_uuid(),'FAM_CURRENT','Synthetic retry recovery request');
update private.fam_owner_request_triage set status='claimed',claimed_by='fam-agent-worker-v1',
  lease_token='a3000000-0000-4000-8000-000000000002',claimed_at=now()-interval '2 minutes',
  lease_expires_at=now()-interval '1 minute',attempt_count=1
where request_id='a3000000-0000-4000-8000-000000000001';
select request_id,lease_token,attempt_count from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
do $test$
begin
  if not exists(select 1 from private.fam_owner_request_triage
    where request_id='a3000000-0000-4000-8000-000000000001' and status='claimed' and attempt_count=2
      and lease_token <> 'a3000000-0000-4000-8000-000000000002'::uuid) then
    raise exception 'Retry did not obtain a new fenced lease';
  end if;
end;
$test$;
-- The previous worker cannot commit against the replacement lease.
select public.finish_fam_owner_request_triage(
  'a3000000-0000-4000-8000-000000000001','fam-agent-worker-v1',
  'a3000000-0000-4000-8000-000000000002','needs_clarification',
  '{"lead_role":"orchestrator","support_roles":[],"next_step":"ask_owner_to_clarify_or_split_request","executor_task_key":null,"risk":"medium","confidence":"low","reason_code":"no_allowlisted_route"}'::jsonb
) as stale_finish \gset
\if :stale_finish
  \echo 'Stale lease completed a reclaimed request'
  \quit 1
\endif
update private.fam_owner_request_triage set lease_expires_at=now()-interval '1 minute'
where request_id='a3000000-0000-4000-8000-000000000001';
select count(*) as after_retry from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
do $test$
begin
  if not exists(select 1 from private.fam_owner_request_triage
    where request_id='a3000000-0000-4000-8000-000000000001' and status='failed'
      and attempt_count=2 and lease_token is null and result_code='attempts_exhausted') then
    raise exception 'A third lease was not prevented';
  end if;
end;
$test$;
rollback;
