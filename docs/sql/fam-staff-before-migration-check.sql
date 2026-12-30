-- Read-only preflight for the pre-staff Qwen RPC baseline. No task rows or
-- function bodies are returned. This is a drift check, not a backup or replay.
-- Run before applying the candidate migrations. A false row requires review.
with expected(signature, source_md5) as (values
  ('public.claim_fam_agent_coder_tasks(text,integer,integer)','e90ec1e1a9ad71de1f6153a975528881'),
  ('public.start_fam_agent_coder_task(uuid,text,integer)','c070f21c37f89ead5cbca79b71591c83'),
  ('public.heartbeat_fam_agent_coder_task(uuid,text,integer)','58d57eefe15ed7c0f4c9925751b1b637'),
  ('public.advance_fam_agent_coder_task(uuid,text,text,integer)','2d133f2a86f5ee0148a6b137ad4a8d2c'),
  ('public.finish_fam_agent_coder_task(uuid,text,text)','e16d80199fb859475e6a8f176544d4f6')
)
select e.signature,
  p.oid is not null as present,
  coalesce(pg_catalog.md5(p.prosrc)=e.source_md5,false) as body_matches,
  coalesce(not p.prosecdef,false) as security_invoker,
  case when p.oid is null then false else
    pg_catalog.has_function_privilege('service_role',p.oid,'execute') and
    not pg_catalog.has_function_privilege('authenticated',p.oid,'execute') and
    not pg_catalog.has_function_privilege('anon',p.oid,'execute') end as grants_match
from expected e left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(e.signature)
order by e.signature;
