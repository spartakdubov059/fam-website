-- Process bounded, deterministic support handoffs. This checks plan contracts
-- and catalog permissions only. It never approves code, legal conclusions or releases.
begin;
create table private.fam_owner_support_reviews (
  request_id uuid primary key references private.fam_owner_request_triage(request_id) on delete restrict,
  evidence jsonb not null check (pg_catalog.jsonb_typeof(evidence)='object'),
  checked_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table private.fam_owner_support_reviews enable row level security;
alter table private.fam_owner_support_reviews force row level security;
revoke all on private.fam_owner_support_reviews from public,anon,authenticated,service_role;
grant select,insert on private.fam_owner_support_reviews to service_role;
-- Keep bounded retry state separate from immutable final review evidence.
create table private.fam_owner_support_retries (
  request_id uuid primary key references private.fam_owner_request_triage(request_id) on delete restrict,
  failures integer not null check (failures between 1 and 3),
  next_attempt_at timestamptz,
  reason text not null check (reason='source_unavailable'),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table private.fam_owner_support_retries enable row level security;
alter table private.fam_owner_support_retries force row level security;
revoke all on private.fam_owner_support_retries from public,anon,authenticated,service_role;
grant select,insert,update on private.fam_owner_support_retries to service_role;
create index fam_owner_support_pending_idx on private.fam_owner_request_triage(updated_at,request_id)
  where status='plan_ready' and request_scope='FAM_CURRENT' and not (plan ? 'support_review');

create function public.process_fam_owner_support_handoffs(p_limit integer default 3)
returns integer language plpgsql security invoker set search_path = ''
as $function$
declare
  item record;
  expected jsonb;
  valid boolean;
  checks jsonb;
  roles jsonb;
  role_key text;
  role_state text;
  evidence jsonb;
  observations jsonb;
  technical jsonb;
  operations jsonb;
  legal_topics jsonb;
  metric text;
  total integer := 0;
  retry_count integer;
  source_missing boolean;
  rpc_ok boolean;
  rls_ok boolean;
  grants_ok boolean;
  fn oid;
  rel oid;
  signature text;
  relation_name text;
begin
  if pg_catalog.current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and current_user <> 'service_role' then
    raise exception 'protected support worker required' using errcode='42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 3 then
    raise exception 'invalid support batch limit' using errcode='22023';
  end if;
  for item in
    select t.request_id,t.plan from private.fam_owner_request_triage t
    where t.status='plan_ready' and t.request_scope='FAM_CURRENT'
      and not (t.plan ? 'support_review')
      and not exists (select 1 from private.fam_owner_support_retries r
        where r.request_id=t.request_id and r.next_attempt_at > pg_catalog.clock_timestamp())
    order by t.updated_at,t.request_id
    for update skip locked limit p_limit
  loop
    expected := case item.plan->>'next_step'
      when 'legal_advisory' then '["safety","quality"]'::jsonb
      when 'security_review' then '["legal","quality"]'::jsonb
      when 'confirm_technical_issue' then '["technical","quality","orchestrator"]'::jsonb
      when 'prepare_safe_preview_options' then '["technical","quality","legal"]'::jsonb
      when 'inspect_aggregate_operations' then case
        when item.plan->'support_roles'='["safety","quality","orchestrator"]'::jsonb
          then '["safety","quality","orchestrator"]'::jsonb else '["safety","quality"]'::jsonb end
      else null end;
    valid := coalesce(expected is not null and item.plan->'support_roles'=expected and
      case item.plan->>'next_step'
        when 'legal_advisory' then item.plan->>'lead_role'='legal' and item.plan->>'reason_code'='legal_scope'
          and item.plan->'legal_advisory'->>'status'='human_review_pending'
        when 'security_review' then item.plan->>'lead_role'='safety' and item.plan->>'reason_code'='security_scope'
          and item.plan->'security_snapshot'->>'state'='observed'
        when 'confirm_technical_issue' then item.plan->>'lead_role'='safety' and item.plan->>'reason_code'='technical_issue'
          and item.plan->'technical_snapshot'->>'request_issue_verified'='false'
        when 'prepare_safe_preview_options' then item.plan->>'lead_role'='growth' and item.plan->>'reason_code'='product_improvement'
          and item.plan->'development_advisory'->>'release_authority'='false'
        when 'inspect_aggregate_operations' then item.plan->>'lead_role'='orchestrator' and item.plan->>'reason_code'='operations_scope'
          and item.plan->'operations_snapshot'->>'state'='observed'
        else false end, false);
    checks := null;
    roles := '[]'::jsonb;
    technical := null; operations := null; legal_topics := '[]'::jsonb;
    if valid then
      rpc_ok := true; rls_ok := true; grants_ok := true;
      foreach signature in array array[
        'public.claim_fam_agent_coder_tasks(text,integer,integer)',
        'public.finish_fam_agent_coder_task(uuid,text,text)',
        'public.claim_fam_owner_request_triage(text,integer,integer)',
        'public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)'
      ] loop
        fn := pg_catalog.to_regprocedure(signature);
        if fn is null then rpc_ok := false;
        elsif pg_catalog.has_function_privilege('anon',fn,'EXECUTE')
          or pg_catalog.has_function_privilege('authenticated',fn,'EXECUTE')
          or not pg_catalog.has_function_privilege('service_role',fn,'EXECUTE')
          or exists(select 1 from pg_catalog.pg_proc p where p.oid=fn and p.prosecdef)
        then rpc_ok := false; end if;
      end loop;
      foreach relation_name in array array['private.fam_agent_tasks','private.fam_owner_requests','private.fam_owner_request_triage'] loop
        rel := pg_catalog.to_regclass(relation_name);
        if rel is null then rls_ok := false; grants_ok := false;
        else
          if not exists(select 1 from pg_catalog.pg_class c where c.oid=rel and c.relrowsecurity) then rls_ok := false; end if;
          if pg_catalog.has_table_privilege('anon',rel,'SELECT,INSERT,UPDATE,DELETE')
            or pg_catalog.has_table_privilege('authenticated',rel,'SELECT,INSERT,UPDATE,DELETE') then grants_ok := false; end if;
        end if;
      end loop;
      if expected ? 'technical' then
        begin
        technical := public.get_fam_technical_health_observation();
        if technical is null or technical->>'state' is null
          or technical->>'state' not in ('unobserved','stale','healthy','issue','repeated_issue')
          or pg_catalog.jsonb_typeof(technical->'consecutive_issues') is distinct from 'number'
          or (technical->>'consecutive_issues') !~ '^[0-9]{1,4}$'
          or (technical->>'consecutive_issues')::integer > 1000
          or pg_catalog.jsonb_typeof(technical->'reasons') is distinct from 'array' then
          technical := null;
        elsif pg_catalog.jsonb_array_length(technical->'reasons') > 4 or exists (
          select 1 from pg_catalog.jsonb_array_elements(technical->'reasons') r
          where pg_catalog.jsonb_typeof(r)<>'string' or (r #>> '{}') not in ('extensions','schedule','cron_execution','rpc_permissions')
        ) then technical := null;
        else technical := pg_catalog.jsonb_build_object('state',technical->'state',
          'consecutive_issues',technical->'consecutive_issues','reasons',technical->'reasons'); end if;
        exception when others then technical := null;
        end;
      end if;
      if expected ? 'orchestrator' and item.plan->>'lead_role'<>'orchestrator' then
        begin
        operations := public.get_fam_agent_queue_health();
        foreach metric in array array['queued','claimed','in_progress','failed_last_24h','expired_leases','oldest_queued_minutes'] loop
          if pg_catalog.jsonb_typeof(operations->metric) is distinct from 'number'
             or (operations->>metric) !~ '^[0-9]{1,9}$' then operations := null; exit; end if;
        end loop;
        if operations is not null then
          operations := pg_catalog.jsonb_build_object('queued',operations->'queued','claimed',operations->'claimed',
            'in_progress',operations->'in_progress','failed_last_24h',operations->'failed_last_24h',
            'expired_leases',operations->'expired_leases','oldest_queued_minutes',operations->'oldest_queued_minutes');
        end if;
        exception when others then operations := null;
        end;
      end if;
      if expected ? 'legal' then
        legal_topics := case when item.plan->>'next_step'='security_review'
          then '["access_control"]'::jsonb else '["general_review"]'::jsonb end;
      end if;
      for role_key in select pg_catalog.jsonb_array_elements_text(expected) loop
        if role_key=item.plan->>'lead_role' then continue; end if;
        role_state := case role_key
          when 'safety' then case when rpc_ok and rls_ok and grants_ok then 'catalog_checks_passed' else 'issues_found' end
          when 'quality' then 'plan_contract_checked'
          when 'legal' then 'human_review_pending'
          when 'technical' then case when technical is null or technical->>'state'='unobserved'
            then 'observation_unavailable' else 'aggregate_observed' end
          when 'orchestrator' then case when operations is null then 'observation_unavailable' else 'routing_checked' end
          else 'not_evaluated' end;
        roles := roles || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('role',role_key,'state',role_state));
      end loop;
      if expected ? 'safety' then
        checks := pg_catalog.jsonb_build_object('protected_rpc_permissions',rpc_ok,
          'private_tables_rls_enabled',rls_ok,'private_tables_no_client_grants',grants_ok);
      end if;
    end if;
    -- Retry only missing source responses, never a failed authorization or
    -- an invalid plan. The triage row is locked, so attempts cannot race.
    source_missing := valid and (
      ((expected ? 'technical') and technical is null) or
      ((expected ? 'orchestrator') and item.plan->>'lead_role'<>'orchestrator' and operations is null)
    );
    if source_missing then
      select coalesce((select failures from private.fam_owner_support_retries
        where request_id=item.request_id),0) + 1 into retry_count;
      if retry_count > 3 then raise exception 'Support retry limit exceeded'; end if;
      insert into private.fam_owner_support_retries as r(request_id,failures,next_attempt_at,reason,updated_at)
      values(item.request_id,retry_count,case retry_count when 1 then pg_catalog.clock_timestamp()+interval '5 minutes'
        when 2 then pg_catalog.clock_timestamp()+interval '15 minutes' else null end,
        'source_unavailable',pg_catalog.clock_timestamp())
      on conflict (request_id) do update set failures=excluded.failures,next_attempt_at=excluded.next_attempt_at,
        reason=excluded.reason,updated_at=excluded.updated_at;
      if retry_count < 3 then
        total := total+1;
        continue;
      end if;
    else
      -- A recovered source cancels its scheduled retry while retaining the record.
      update private.fam_owner_support_retries set next_attempt_at=null,updated_at=pg_catalog.clock_timestamp()
      where request_id=item.request_id and next_attempt_at is not null;
    end if;
    observations := pg_catalog.jsonb_build_object('technical',technical,'operations',operations,'legal_topics',legal_topics);
    evidence := pg_catalog.jsonb_build_object('version',1,'contract_valid',valid,
      'roles',roles,'security_checks',checks,'observations',observations,'release_authorized',false,'checked_at',pg_catalog.clock_timestamp());
    insert into private.fam_owner_support_reviews(request_id,evidence) values(item.request_id,evidence);
    update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('support_review',evidence)
      where request_id=item.request_id;
    total := total+1;
  end loop;
  return total;
end;
$function$;
revoke all on function public.process_fam_owner_support_handoffs(integer) from public,anon,authenticated;
grant execute on function public.process_fam_owner_support_handoffs(integer) to service_role;

-- The public governance report receives only thresholded role signals.
-- A plan-contract check is not independent code QA, and an infrastructure
-- observation is not a Qwen execution.
create or replace function public.get_fam_staff_handoff_evidence()
returns table(role_key text, observed boolean)
language sql stable security invoker set search_path = ''
as $function$
  with recent as (
    select plan from private.fam_owner_request_triage
    where request_scope='FAM_CURRENT' and status='plan_ready'
      and updated_at >= pg_catalog.now()-interval '7 days'
      and updated_at <= pg_catalog.now()+interval '5 minutes'
  ), support as (
    select r.evidence from private.fam_owner_support_reviews r
    join private.fam_owner_request_triage t on t.request_id=r.request_id
    where t.request_scope='FAM_CURRENT' and r.checked_at >= pg_catalog.now()-interval '7 days'
      and r.checked_at <= pg_catalog.now()+interval '5 minutes'
      and r.evidence->>'contract_valid'='true'
  )
  select 'orchestrator', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='orchestrator' and plan->'operations_snapshot'->>'role'='orchestrator'
    and plan->'operations_snapshot'->>'state'='observed')
  union all select 'safety', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='safety' and plan->'security_snapshot'->>'role'='safety'
    and plan->'security_snapshot'->>'state'='observed')
  union all select 'legal', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='legal' and plan->'legal_advisory'->>'role'='legal'
    and plan->'legal_advisory'->>'status'='human_review_pending'
    and plan->'legal_advisory'->>'release_authority'='false')
  union all select 'growth', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='growth' and plan->'development_advisory'->>'role'='growth'
    and plan->'development_advisory'->>'state' in ('confirmed','checked_no_signal','partial_data')
    and plan->'development_advisory'->>'release_authority'='false')
  union all select 'technical', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from support
    where evidence->'roles' @> '[{"role":"technical","state":"aggregate_observed"}]'::jsonb)
  union all select 'quality', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from support
    where evidence->'roles' @> '[{"role":"quality","state":"plan_contract_checked"}]'::jsonb);
$function$;
revoke all on function public.get_fam_staff_handoff_evidence() from public,anon,authenticated;
grant execute on function public.get_fam_staff_handoff_evidence() to service_role;
commit;
