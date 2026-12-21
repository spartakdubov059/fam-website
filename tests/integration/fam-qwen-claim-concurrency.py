"""Synthetic concurrency test. Requires the disposable fixture, never a remote database."""
import concurrent.futures
import os
import re
import subprocess

if (os.environ.get("FAM_DISPOSABLE_DB_TEST") != "1" or
        os.environ.get("PGHOST") != "127.0.0.1" or
        os.environ.get("PGDATABASE") != "postgres"):
    raise SystemExit("disposable_database_required")

def sql(statement):
    result = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
        input=statement, text=True, capture_output=True, timeout=30,
    )
    if result.returncode:
        raise RuntimeError("synthetic_sql_failed")
    return result.stdout.strip()

if sql("select to_regclass('private.fam_disposable_qwen_test_marker') is not null;") != "t":
    raise SystemExit("disposable_fixture_required")

sql("""insert into private.fam_agent_tasks
  (agent_key,task_type,title,description,status,source,approval_required,payload)
  select 'technical','coder_patch_request','Synthetic','Synthetic','queued','scheduled_audit',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"worker_expired_lease","page_area":"agent_infrastructure","occurrences":1}'::jsonb
  from generate_series(1,12);""")

def claim(worker):
    return sql("set role service_role; select id from public.claim_fam_agent_coder_tasks("
               "'fam-agent-qwen-coder-v1-%d-1',1,7200);" % worker)

with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
    ids = list(pool.map(claim, range(1001, 1013)))
if len(set(ids)) != 12 or not all(re.fullmatch(r"[0-9a-f-]{36}", x) for x in ids):
    raise AssertionError("duplicate_or_missing_claim")

task = ids[0]
sql("update private.fam_agent_tasks set lease_expires_at=now()-interval '1 second' where id='%s';" % task)
if claim(2000) != task:
    raise AssertionError("cross_run_recovery_failed")
if sql("set role service_role; select public.heartbeat_fam_agent_coder_task("
       "'%s','fam-agent-qwen-coder-v1-1001-1',1800);" % task) != "f":
    raise AssertionError("stale_worker_accepted")
sql("update private.fam_agent_tasks set lease_expires_at=now()-interval '1 second' where id='%s';" % task)
if claim(2001) or sql("select status||':'||attempt_count from private.fam_agent_tasks where id='%s';" % task) != "failed:2":
    raise AssertionError("attempt_limit_failed")
print("QWEN_CONCURRENT_LEASES_OK: 12 distinct; recovery and attempt limit verified")
