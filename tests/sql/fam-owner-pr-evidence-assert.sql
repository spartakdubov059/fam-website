-- Synthetic evidence only; all mutations are rolled back.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '99999999-9999-4999-8999-999999999999','FAM_CURRENT','Провести аудит доступности интерфейса'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
);
select id as task_id from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) \gset
select public.start_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1',1800);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','model_generated',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',4242,
  'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('a',40));
select count(*)=1 as listed from public.list_fam_owner_pr_observations()
where task_id=:'task_id'::uuid and pr_number=4242 and head_sha=repeat('a',40) \gset
\if :listed
\else
  \echo 'PR evidence missing'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'merged',null,repeat('b',40),null) as order_guard \gset
\if :order_guard
\else
  \echo 'Merge accepted without owner approval'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('c',40),'owner_approved','review',null,null) as sha_guard \gset
\if :sha_guard
\else
  \echo 'Wrong head accepted'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'owner_approved','review',null,null) as approved \gset
\if :approved
\else
  \echo 'Approval not recorded'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'merged',null,repeat('b',40),null) as merged \gset
\if :merged
\else
  \echo 'Merge not recorded'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('c',40),'123') as merge_guard \gset
\if :merge_guard
\else
  \echo 'Wrong merge commit accepted'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('b',40),'123') as suites_guard \gset
\if :suites_guard
\else
  \echo 'Postmerge accepted without safety suite'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('b',40),'123','456','789') as verified \gset
\if :verified
\else
  \echo 'Postmerge not recorded'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('b',40),'123','456','789') as duplicate \gset
\if :duplicate
\else
  \echo 'Duplicate evidence was not idempotent'
  \quit 1
\endif
reset role;
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select count(*)=1 as owner_visible from public.get_fam_owner_request_triage(:'test_request'::uuid)
where task_status='completed' and task_result='postmerge_verified' and pr_number=4242 \gset
\if :owner_visible
\else
  \echo 'Owner did not see verified result'
  \quit 1
\endif
reset role;
select not has_function_privilege('authenticated','public.record_fam_owner_pr_observation(uuid,integer,text,text,text,text,text,text,text)','EXECUTE') as private_rpc \gset
\if :private_rpc
\else
  \echo 'Owner can forge evidence'
  \quit 1
\endif
-- A completed row or an untrusted event cannot establish a no-patch result.
do $test$
declare r uuid := pg_catalog.gen_random_uuid(); t uuid := pg_catalog.gen_random_uuid(); outcome text;
begin
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  values(r,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
    'FAM_CURRENT','Synthetic completion evidence test');
  insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,approval_required)
  values(t,'technical','coder_patch_request','Synthetic completion','Synthetic test only',
    'owner_request','completed',false);
  update private.fam_owner_request_triage set status='task_queued',agent_task_id=t,
    finished_at=pg_catalog.now() where request_id=r;
  select task_result into outcome from public.get_fam_owner_request_triage(r);
  if outcome is distinct from 'completion_unverified' then raise exception 'Unverified completion misreported'; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values(t,'completed','untrusted','Synthetic event','{"stage":"model_no_patch"}');
  select task_result into outcome from public.get_fam_owner_request_triage(r);
  if outcome is distinct from 'completion_unverified' then raise exception 'Untrusted completion accepted'; end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values(t,'completed','fam-agent-qwen-coder-v1-1001-1','Synthetic event','{"stage":"model_no_patch"}');
  select task_result into outcome from public.get_fam_owner_request_triage(r);
  if outcome is distinct from 'no_patch' then raise exception 'Verified no-patch completion missing'; end if;
end;
$test$;
-- A changed head invalidates the old candidate and cannot be approved.
do $test$
declare r uuid := pg_catalog.gen_random_uuid(); t uuid := pg_catalog.gen_random_uuid(); outcome text;
begin
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  values(r,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
    'FAM_CURRENT','Synthetic revision test');
  insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,
    approval_required,pr_url,commit_sha)
  values(t,'technical','coder_patch_request','Synthetic revision','Synthetic only',
    'owner_request','awaiting_approval',false,
    'https://github.com/spartakdubov059/fam-website/pull/4245',repeat('a',40));
  update private.fam_owner_request_triage set status='task_queued',agent_task_id=t,
    finished_at=pg_catalog.now() where request_id=r;
  if public.record_fam_owner_pr_observation(t,4245,repeat('c',40),'revision_changed') or
     public.record_fam_owner_pr_observation(t,4245,repeat('a',40),'revision_changed','review') then
    raise exception 'Invalid revision evidence accepted';
  end if;
  if not public.record_fam_owner_pr_observation(t,4245,repeat('a',40),'revision_changed') or
     not public.record_fam_owner_pr_observation(t,4245,repeat('a',40),'revision_changed') then
    raise exception 'Revision change not idempotent';
  end if;
  if not exists (select 1 from private.fam_agent_tasks where id=t and status='blocked' and finished_at is not null) or
     public.record_fam_owner_pr_observation(t,4245,repeat('a',40),'owner_approved','review') or
     public.record_fam_owner_pr_observation(t,4245,repeat('a',40),'merged',null,repeat('b',40)) then
    raise exception 'Changed revision was allowed to advance';
  end if;
  select task_result into outcome from public.get_fam_owner_request_triage(r);
  if outcome is distinct from 'revision_changed' then raise exception 'Revision status not projected'; end if;
end;
$test$;
-- Unresolved early PRs must not starve later owner requests.
do $test$
declare v_request_id uuid := pg_catalog.gen_random_uuid(); v_task_id uuid := pg_catalog.gen_random_uuid();
begin
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  values(v_request_id,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
    'FAM_CURRENT','Synthetic closed PR test');
  insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,
    approval_required,pr_url,commit_sha)
  values(v_task_id,'technical','coder_patch_request','Synthetic closure','Synthetic only',
    'owner_request','awaiting_approval',false,
    'https://github.com/spartakdubov059/fam-website/pull/4244',repeat('a',40));
  update private.fam_owner_request_triage t set status='task_queued',agent_task_id=v_task_id,
    finished_at=pg_catalog.now() where t.request_id=v_request_id;
  if public.record_fam_owner_pr_observation(v_task_id,4244,repeat('c',40),'pr_closed') or
     public.record_fam_owner_pr_observation(v_task_id,4244,repeat('a',40),'pr_closed','review') then
    raise exception 'Invalid closure evidence accepted';
  end if;
  if not public.record_fam_owner_pr_observation(v_task_id,4244,repeat('a',40),'pr_closed') or
     not public.record_fam_owner_pr_observation(v_task_id,4244,repeat('a',40),'pr_closed') then
    raise exception 'Closure not idempotent';
  end if;
  if not exists (select 1 from private.fam_agent_tasks t where t.id=v_task_id and t.status='blocked') or
     exists (select 1 from private.fam_agent_task_events e where e.task_id=v_task_id and e.metadata->>'stage'='owner_approved') or
     public.record_fam_owner_pr_observation(v_task_id,4244,repeat('a',40),'owner_approved','review') then
    raise exception 'Closed PR was treated as approved';
  end if;
end;
$test$;
do $test$
declare i integer; v_request_id uuid; v_task_id uuid; first_batch uuid[]; second_batch uuid[];
begin
  for i in 1..22 loop
    v_request_id := pg_catalog.gen_random_uuid();
    v_task_id := pg_catalog.gen_random_uuid();
    insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
    values(v_request_id,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
      'FAM_CURRENT','Synthetic queue pagination test');
    insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,
      approval_required,pr_url,commit_sha)
    values(v_task_id,'technical','coder_patch_request','Synthetic scan','Synthetic scan only',
      'owner_request','awaiting_approval',false,
      'https://github.com/spartakdubov059/fam-website/pull/' || (5000+i),repeat('a',40));
    update private.fam_owner_request_triage t set status='task_queued',agent_task_id=v_task_id,
      finished_at=pg_catalog.now() where t.request_id=v_request_id;
  end loop;
  update private.fam_owner_pr_scan_cursor set last_task_id=null where singleton;
  select array_agg(x.task_id) into first_batch from public.list_fam_owner_pr_observations() x;
  select array_agg(x.task_id) into second_batch from public.list_fam_owner_pr_observations() x;
  if cardinality(first_batch) is distinct from 20 or cardinality(second_batch) is distinct from 2
     or first_batch && second_batch then raise exception 'Owner PR scan starved or duplicated'; end if;
  select array_agg(x.task_id) into second_batch from public.list_fam_owner_pr_observations() x;
  if first_batch is distinct from second_batch then raise exception 'Owner PR scan did not wrap'; end if;
end;
$test$;
-- A legacy or inconsistent RU link must never enter CURRENT GitHub observation.
do $test$
declare r uuid := pg_catalog.gen_random_uuid(); t uuid := pg_catalog.gen_random_uuid(); i integer;
begin
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  values(r,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
    'FAM_CURRENT','Synthetic scope isolation test');
  insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,source,status,
    approval_required,pr_url,commit_sha)
  values(t,'technical','coder_patch_request','Synthetic RU scan','Synthetic scan only',
    'owner_request','awaiting_approval',false,
    'https://github.com/spartakdubov059/fam-website/pull/99999998',repeat('c',40));
  update private.fam_owner_request_triage set status='task_queued',agent_task_id=t,
    request_scope='FAM_RU',finished_at=pg_catalog.now() where request_id=r;
  update private.fam_owner_pr_scan_cursor set last_task_id=null where singleton;
  for i in 1..5 loop
    if exists(select 1 from public.list_fam_owner_pr_observations() x where x.task_id=t) then
      raise exception 'RU task appeared in CURRENT PR scan';
    end if;
  end loop;
  if public.record_fam_owner_pr_observation(t,99999998,repeat('c',40),'owner_approved','review') then
    raise exception 'RU task crossed CURRENT PR observation boundary';
  end if;
end;
$test$;
rollback;
\echo FAM_OWNER_PR_EVIDENCE_PASSED
