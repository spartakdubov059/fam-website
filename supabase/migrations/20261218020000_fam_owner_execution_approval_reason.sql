-- A recognized request blocked by the model opt-in is not an unrecognized request.
-- Preserve the existing clarification state and all execution permissions.
begin;

alter table private.fam_owner_request_triage
  drop constraint fam_owner_request_triage_result_code_check;
alter table private.fam_owner_request_triage
  add constraint fam_owner_request_triage_result_code_check check (result_code in (
    '', 'legal_scope', 'security_scope', 'technical_issue', 'product_improvement',
    'operations_scope', 'no_allowlisted_route', 'privacy_review_required',
    'request_contract_invalid', 'request_shape_invalid', 'lease_expired', 'attempts_exhausted',
    'qwen_approval_required'
  ));

alter table private.fam_owner_request_triage_events
  drop constraint fam_owner_request_triage_events_summary_check;
alter table private.fam_owner_request_triage_events
  add constraint fam_owner_request_triage_events_summary_check check (summary in (
    'Поручение поставлено в очередь Босса.',
    'Босс начал ограниченный разбор поручения.',
    'Аренда разбора истекла; запланирован ограниченный повтор.',
    'Разбор завершён: подготовлен предварительный план без запуска исполнителей.',
    'Поддерживаемое поручение передано Qwen по фиксированному шаблону.',
    'Ограниченное поручение по публичному интерфейсу передано Qwen; независимая QA обязательна.',
    'Нужно уточнение: безопасный маршрут не подтверждён.',
    'Разбор остановлен после исчерпания попыток.',
    'Поручение распознано; запуск Qwen требует отдельного согласования.'
  ));

do $migration$
declare
  fn regprocedure := 'public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)'::regprocedure;
  definition text;
  allowed_anchor text := $anchor$'no_allowlisted_route','privacy_review_required','request_contract_invalid','request_shape_invalid'$anchor$;
  assignment_anchor text := $anchor$  v_task_key := p_plan->>'executor_task_key';$anchor$;
  summary_anchor text := $anchor$else 'Нужно уточнение: безопасный маршрут не подтверждён.' end;$anchor$;
begin
  if exists (select 1 from pg_catalog.pg_proc where oid=fn and prosecdef)
     or pg_catalog.has_function_privilege('authenticated',fn,'EXECUTE')
     or pg_catalog.has_function_privilege('anon',fn,'EXECUTE') then
    raise exception 'Unexpected owner triage privileges';
  end if;
  definition := pg_catalog.pg_get_functiondef(fn);
  if pg_catalog.strpos(definition,allowed_anchor)=0
     or pg_catalog.strpos(definition,assignment_anchor)=0
     or pg_catalog.strpos(definition,summary_anchor)=0
     or pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,allowed_anchor,'')) <> pg_catalog.length(allowed_anchor)
     or pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,assignment_anchor,'')) <> pg_catalog.length(assignment_anchor) then
    raise exception 'Unexpected owner triage contract';
  end if;
  definition := pg_catalog.replace(definition,allowed_anchor,
    $replacement$'no_allowlisted_route','privacy_review_required','request_contract_invalid','request_shape_invalid','qwen_approval_required'$replacement$);
  definition := pg_catalog.replace(definition,assignment_anchor,$replacement$  if p_plan->>'reason_code'='qwen_approval_required'
     and (p_status is distinct from 'needs_clarification' or p_plan->>'risk' is distinct from 'low') then
    raise exception 'Invalid approval-only reason' using errcode='22023';
  end if;
  v_task_key := p_plan->>'executor_task_key';$replacement$);
  definition := pg_catalog.replace(definition,summary_anchor,$replacement$else case
      when p_plan->>'reason_code'='qwen_approval_required'
      then 'Поручение распознано; запуск Qwen требует отдельного согласования.'
      else 'Нужно уточнение: безопасный маршрут не подтверждён.' end end;$replacement$);
  execute definition;
end;
$migration$;
commit;
