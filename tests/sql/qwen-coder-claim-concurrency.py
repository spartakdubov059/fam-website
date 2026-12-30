#!/usr/bin/env python3
"""Disposable PostgreSQL test for concurrent run-scoped Qwen claims."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import os
import subprocess


if (os.environ.get("FAM_DISPOSABLE_DB_TEST") != "1" or
        os.environ.get("PGHOST") not in ("localhost", "127.0.0.1") or
        os.environ.get("PGDATABASE") != "postgres" or
        os.environ.get("PGUSER") != "postgres"):
    raise SystemExit("disposable_database_required")

CLAIMERS = 12
PREFIX = "fam-qwen-concurrency-" + uuid4().hex
WORKERS = [f"fam-agent-qwen-coder-v1-{930000000000 + i}-1" for i in range(CLAIMERS)]


def psql(sql, *, capture=False):
    environment = os.environ.copy()
    environment.setdefault("PGHOST", "127.0.0.1")
    environment.setdefault("PGPORT", "5432")
    environment.setdefault("PGUSER", "postgres")
    environment.setdefault("PGDATABASE", "fam_owner_test")
    result = subprocess.run(
        [
            "psql",
            "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql,
        ],
        text=True,
        capture_output=capture,
        check=False,
        timeout=30,
        env=environment,
    )
    if result.returncode != 0:
        raise RuntimeError(f"isolated PostgreSQL command failed with exit code {result.returncode}")
    return result.stdout.strip() if capture else ""


seed = f"""
set role service_role;
set request.jwt.claim.role = 'service_role';
do $qwen_concurrency$
begin
  for i in 1..{CLAIMERS} loop
    insert into private.fam_agent_tasks(
      agent_key, task_type, title, description, priority, status, source,
      approval_required, payload, max_attempts
    ) values (
      'technical', 'coder_patch_request', '{PREFIX} ' || i,
      'Synthetic concurrency check; contains no user data.', 'urgent', 'queued',
      'scheduled_audit', false,
      jsonb_build_object('task_key','audit_accessibility','event_code','js_runtime','page_area','other','occurrences',999),
      2
    );
  end loop;
end
$qwen_concurrency$;
"""
psql(seed)

barrier = Barrier(CLAIMERS)


def claim(worker):
    sql = f"""
    set role service_role;
    set request.jwt.claim.role = 'service_role';
    select id::text from public.claim_fam_agent_coder_tasks('{worker}', 1, 7200);
    """
    barrier.wait(timeout=20)
    value = psql(sql, capture=True)
    if not value:
        raise RuntimeError("a concurrent Qwen claimant received no synthetic task")
    rows = value.splitlines()
    if len(rows) != 1:
        raise RuntimeError("a Qwen claimant received an unexpected number of tasks")
    return worker, rows[0]


with ThreadPoolExecutor(max_workers=CLAIMERS) as pool:
    claims = list(pool.map(claim, WORKERS))

ids = [task_id for _, task_id in claims]
if len(set(ids)) != CLAIMERS:
    raise RuntimeError("two concurrent Qwen runs claimed the same task")

worker_literals = ",".join("'" + worker + "'" for worker in WORKERS)
check_sql = f"""
set role service_role;
set request.jwt.claim.role = 'service_role';
select count(*) || '|' || count(distinct claimed_by) || '|' ||
       count(*) filter (where status='claimed' and attempt_count=1 and claimed_by in ({worker_literals}))
from private.fam_agent_tasks where title like '{PREFIX} %';
"""
counts = psql(check_sql, capture=True)
if counts != f"{CLAIMERS}|{CLAIMERS}|{CLAIMERS}":
    raise RuntimeError("concurrent Qwen claims did not preserve one owner and one attempt per task")

print(f"QWEN_CONCURRENT_CLAIMS_PASSED: {CLAIMERS} workers claimed {CLAIMERS} distinct synthetic tasks.")
