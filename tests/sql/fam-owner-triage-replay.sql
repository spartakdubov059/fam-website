-- Runs after the inbox and Boss-triage migrations against a disposable PostgreSQL.
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111') on conflict do nothing;
insert into private.fam_owner_authorizations(user_id, enabled)
values ('11111111-1111-4111-8111-111111111111', true)
on conflict (user_id) do update set enabled = true;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;

select request_id as first_request_id
from public.submit_fam_owner_request(
  '22222222-2222-4222-8222-222222222222', 'FAM_CURRENT', 'Проверить синтетическую ошибку страницы'
) \gset
select request_id as duplicate_request_id, inserted as duplicate_inserted
from public.submit_fam_owner_request(
  '22222222-2222-4222-8222-222222222222', 'FAM_CURRENT', 'Проверить синтетическую ошибку страницы'
) \gset
\if :duplicate_inserted
  \echo 'duplicate intake unexpectedly inserted a second request'
  \quit 1
\endif

-- The authenticated owner sees only the structured plan for the owner's own request.
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select request_id as claimed_request_id, lease_token as first_lease_token
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request_id'::uuid, 'fam-agent-worker-v1', :'first_lease_token'::uuid, 'plan_ready',
  '{"lead_role":"safety","support_roles":["technical","quality","orchestrator"],"next_step":"confirm_technical_issue","risk":"medium","confidence":"high","reason_code":"technical_issue"}'::jsonb
) as first_finish \gset
\if :first_finish
\else
  \echo 'valid leased result did not finish'
  \quit 1
\endif

reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select count(*) > 0 as owner_status_visible
from public.get_fam_owner_request_triage(:'first_request_id'::uuid) \gset
\if :owner_status_visible
\else
  \echo 'owner cannot read own triage status'
  \quit 1
\endif

do $$ begin
  begin
    perform count(*) from private.fam_owner_requests;
    raise exception 'authenticated role unexpectedly read private request text';
  exception when insufficient_privilege then null;
  end;
end $$;

-- A second request is reclaimed once after expiry and then stops after attempt two.
reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select request_id as retry_request_id
from public.submit_fam_owner_request(
  '33333333-3333-4333-8333-333333333333', 'FAM_CURRENT', 'Проверить синтетический сбой очереди'
) \gset
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select request_id as first_retry_claim, lease_token as ignored_token
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
reset role;
update private.fam_owner_request_triage
set lease_expires_at = pg_catalog.clock_timestamp() - interval '1 second'
where request_id = :'retry_request_id'::uuid;
set role service_role;
select request_id as second_retry_claim, lease_token as second_retry_token, (attempt_count = 2) as second_attempt_is_two
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
\if :second_attempt_is_two
\else
  \echo 'expired lease was not reclaimed as attempt two'
  \quit 1
\endif
reset role;
update private.fam_owner_request_triage
set lease_expires_at = pg_catalog.clock_timestamp() - interval '1 second'
where request_id = :'retry_request_id'::uuid;
set role service_role;
select count(*) = 0 as exhausted_call_returns_no_lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
\if :exhausted_call_returns_no_lease
\else
  \echo 'exhausted request was claimed again'
  \quit 1
\endif
select status = 'failed' and attempt_count = 2 as exhausted_stopped
from private.fam_owner_request_triage where request_id = :'retry_request_id'::uuid \gset
\if :exhausted_stopped
\else
  \echo 'request did not stop after two attempts'
  \quit 1
\endif
reset role;
select count(*) >= 3 as request_history_retained
from private.fam_owner_request_triage_events where request_id = :'retry_request_id'::uuid \gset
\if :request_history_retained
\else
  \echo 'retry event history missing'
  \quit 1
\endif

\echo 'Owner intake, private status, plan persistence, lease recovery and retry cap passed.'
