-- A bounded advisory handoff. No free text, legal approval or release authority.
begin;
create function public.complete_fam_owner_legal_advisory(p_request_id uuid)
returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare
  v_plan jsonb;
  v_text text;
  v_topics text[] := array[]::text[];
  v_advisory jsonb;
begin
  if pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     and current_user <> 'service_role' then
    raise exception 'protected legal advisory worker required' using errcode = '42501';
  end if;
  select t.plan,r.request_text into v_plan,v_text from private.fam_owner_request_triage t
  join private.fam_owner_requests r on r.id=t.request_id
  where t.request_id=p_request_id and t.request_scope='FAM_CURRENT' and t.status='plan_ready'
    and t.plan->>'lead_role'='legal' and t.plan->>'next_step'='legal_advisory'
    and t.plan->>'reason_code'='legal_scope' and t.agent_task_id is null
  for update of t;
  if not found then return false; end if;
  -- Classification is a preliminary risk screen, never a legal conclusion.
  -- Only fixed topic codes are persisted; the request text is not copied.
  if v_text ~* '(персональн|личн.*данн|privacy|ученик|школьник|детей)' then v_topics := pg_catalog.array_append(v_topics,'personal_data'); end if;
  if v_text ~* '(доступ|рол[ьи]|прав[ао]|авторизац|rls|auth)' then v_topics := pg_catalog.array_append(v_topics,'access_control'); end if;
  if v_text ~* '(внешн|передач|сервис|api|third.party)' then v_topics := pg_catalog.array_append(v_topics,'external_processing'); end if;
  if v_text ~* '(модерац|травл|угроз|moderation)' then v_topics := pg_catalog.array_append(v_topics,'moderation'); end if;
  if pg_catalog.cardinality(v_topics)=0 then v_topics := array['general_review']; end if;
  v_advisory := pg_catalog.jsonb_build_object('version',1,'role','legal','status','human_review_pending',
    'source_verification','not_performed','release_authority',false,'topics',pg_catalog.to_jsonb(v_topics));
  if v_plan ? 'legal_advisory' then return v_plan->'legal_advisory'=v_advisory; end if;
  update private.fam_owner_request_triage
  set plan=plan || pg_catalog.jsonb_build_object('legal_advisory',v_advisory),
      updated_at=pg_catalog.clock_timestamp()
  where request_id=p_request_id;
  return true;
end;
$function$;
revoke all on function public.complete_fam_owner_legal_advisory(uuid) from public,anon,authenticated;
grant execute on function public.complete_fam_owner_legal_advisory(uuid) to service_role;

-- Commit the advisory together with the Boss handoff. A failed advisory rolls
-- back the handoff so the existing lease recovery can retry it safely.
create function private.on_fam_owner_legal_advisory()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
begin
  if new.status='plan_ready' and new.request_scope='FAM_CURRENT'
     and new.plan->>'lead_role'='legal' and new.plan->>'next_step'='legal_advisory'
     and new.plan->>'reason_code'='legal_scope' then
    if not public.complete_fam_owner_legal_advisory(new.request_id) then
      raise exception 'legal advisory handoff failed';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_legal_advisory() from public,anon,authenticated;
grant execute on function private.on_fam_owner_legal_advisory() to service_role;
create trigger fam_owner_legal_advisory_handoff
after update of status on private.fam_owner_request_triage
for each row when (new.status='plan_ready') execute function private.on_fam_owner_legal_advisory();
commit;
