-- QA failure can happen before or after the qa_passed RPC response is recorded.
-- In both cases the owning task must move to blocked instead of waiting for lease expiry.
-- Replace the previous four-argument RPC with one that can atomically retain PR evidence.
alter table private.fam_agent_tasks
  drop constraint if exists fam_agent_tasks_status_check;
alter table private.fam_agent_tasks
  add constraint fam_agent_tasks_status_check
  check (status in ('queued','claimed','in_progress','awaiting_approval','blocked','completed','failed','cancelled'));

alter table private.fam_agent_tasks
  add column if not exists pr_url text,
  add column if not exists commit_sha text;

do $constraints$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'private.fam_agent_tasks'::regclass
      and conname = 'fam_agent_tasks_pr_evidence_pair_check'
  ) then
    alter table private.fam_agent_tasks
      add constraint fam_agent_tasks_pr_evidence_pair_check
      check ((pr_url is null) = (commit_sha is null));
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'private.fam_agent_tasks'::regclass
      and conname = 'fam_agent_tasks_pr_url_check'
  ) then
    alter table private.fam_agent_tasks
      add constraint fam_agent_tasks_pr_url_check
      check (pr_url is null or pr_url ~ '^https://github\.com/spartakdubov059/fam-website/pull/[1-9][0-9]{0,7}$');
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'private.fam_agent_tasks'::regclass
      and conname = 'fam_agent_tasks_commit_sha_check'
  ) then
    alter table private.fam_agent_tasks
      add constraint fam_agent_tasks_commit_sha_check
      check (commit_sha is null or commit_sha ~ '^[0-9a-f]{40}$');
  end if;
end;
$constraints$;

drop function if exists public.advance_fam_agent_coder_task(uuid, text, text, integer);

create or replace function public.advance_fam_agent_coder_task(
  p_task_id uuid,
  p_worker_id text,
  p_stage text,
  p_pr_number integer default null,
  p_pr_url text default null,
  p_commit_sha text default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_expected text;
  v_summary text;
  v_event text := 'progress';
  v_status text := 'in_progress';
  v_updated uuid;
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then
    raise exception 'invalid coder worker';
  end if;
  case p_stage
    when 'model_generated' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
    when 'qa_passed' then
      v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
      v_summary := 'Независимая QA прошла; PR ещё не создан.';
    when 'pr_created' then
      v_expected := 'Независимая QA прошла; PR ещё не создан.';
      v_summary := 'PR создан после независимой QA; ожидает решения владельца.';
      v_status := 'awaiting_approval';
    when 'pr_ci_failed' then
      v_expected := 'Независимая QA прошла; PR ещё не создан.';
      v_summary := 'PR создан, но его независимый CI не прошёл; исправление не считается внедрённым.';
      v_status := 'blocked';
      v_event := 'blocked';
    when 'pr_creation_failed' then
      v_expected := 'Независимая QA прошла; PR ещё не создан.';
      v_summary := 'Независимая QA прошла, но подготовка PR не завершилась; задание остановлено без повтора Qwen.';
      v_status := 'failed';
      v_event := 'failed';
    when 'qa_unavailable' then
      v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
      v_summary := 'Независимая QA не состоялась из-за сбоя среды; качество изменения не установлено.';
      v_status := 'blocked';
      v_event := 'blocked';
    when 'qa_failed' then
      v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';
      v_summary := 'Независимая QA не прошла; изменение не считается выполненным.';
      v_status := 'blocked';
      v_event := 'blocked';
    when 'model_no_patch' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Локальная модель не предложила подтверждённое исправление.';
      v_status := 'completed';
      v_event := 'completed';
    when 'model_failed' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Локальный анализатор завершился с ошибкой.';
      v_status := 'failed';
      v_event := 'failed';
    when 'model_blocked' then
      v_expected := 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.';
      v_summary := 'Задание остановлено защитными ограничениями.';
      v_status := 'blocked';
      v_event := 'blocked';
    else
      raise exception 'invalid coder lifecycle stage';
  end case;
  if p_stage in ('pr_created','pr_ci_failed') and
      (p_pr_number is null or p_pr_number < 1 or p_pr_number > 99999999) then
    raise exception 'invalid pull request number';
  end if;
  if p_stage in ('pr_created','pr_ci_failed') and (p_pr_url is null or p_commit_sha is null) then
    raise exception 'PR URL and commit SHA are required for PR lifecycle stages';
  end if;
  if p_stage not in ('pr_created','pr_ci_failed') and p_pr_number is not null then
    raise exception 'pull request number is not allowed for this lifecycle stage';
  end if;
  if (p_pr_url is null) <> (p_commit_sha is null) then
    raise exception 'pull request URL and commit SHA must be supplied together';
  end if;
  if p_pr_url is not null and (
      p_stage not in ('pr_created','pr_ci_failed')
      or p_pr_url !~ '^https://github\.com/spartakdubov059/fam-website/pull/[1-9][0-9]{0,7}$'
      or pg_catalog.regexp_replace(p_pr_url, '^.*/', '') <> p_pr_number::text
      or p_commit_sha !~ '^[0-9a-f]{40}$'
  ) then
    raise exception 'invalid pull request evidence';
  end if;

  update private.fam_agent_tasks as t
  set status = v_status,
      result_summary = v_summary,
      pr_url = coalesce(p_pr_url, t.pr_url),
      commit_sha = coalesce(p_commit_sha, t.commit_sha),
      finished_at = case when v_status in ('completed','failed') then pg_catalog.now() else null end,
      lease_expires_at = case
        when v_status in ('completed','failed','blocked') or p_stage = 'pr_created' then null
        when p_stage in ('model_generated','qa_passed') then
          pg_catalog.now() + pg_catalog.make_interval(secs => 7200)
        else t.lease_expires_at
      end,
      updated_at = pg_catalog.now()
  where t.id = p_task_id and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and t.approval_required = false
    and t.source in ('system','scheduled_audit') and t.claimed_by = p_worker_id
    and t.status = 'in_progress'
    and (
      t.result_summary = v_expected
      or (p_stage = 'qa_failed' and t.result_summary = 'Независимая QA прошла; PR ещё не создан.')
    )
    and t.lease_expires_at > pg_catalog.now()
  returning t.id into v_updated;
  if v_updated is null then return false; end if;
  if p_stage = 'pr_ci_failed' then
    -- Preserve the fact that a verified PR exists before recording its failed CI.
    -- INTEGRATOR uses both events to bind follow-up to this exact PR.
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
    values (v_updated,'progress',p_worker_id,
      'PR создан после независимой QA; ожидает решения владельца.',
      pg_catalog.jsonb_build_object(
        'stage','pr_created','pr_number',p_pr_number,'pr_url',p_pr_url,'commit_sha',p_commit_sha
      ));
  end if;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (v_updated,v_event,p_worker_id,v_summary,
    case when p_pr_number is null then pg_catalog.jsonb_build_object('stage',p_stage)
      else pg_catalog.jsonb_build_object('stage',p_stage,'pr_number',p_pr_number) end
    || case when p_pr_url is null then '{}'::jsonb
      else pg_catalog.jsonb_build_object('pr_url',p_pr_url,'commit_sha',p_commit_sha) end);
  if v_status in ('completed','failed','blocked') or p_stage = 'pr_created' then
    update private.fam_agent_tasks set claimed_by = null, claimed_at = null
    where id = v_updated;
  end if;
  return true;
end;
$function$;

revoke all on function public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text) to service_role;
