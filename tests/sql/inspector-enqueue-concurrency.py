#!/usr/bin/env python3
"""Exercise Inspector admission in the disposable governance PostgreSQL fixture only."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import json
import os
import subprocess
from uuid import uuid4

if os.environ.get("PGHOST") not in ("127.0.0.1", "localhost") or os.environ.get("PGDATABASE") != "fam_owner_test":
    raise RuntimeError("This test requires the disposable local fam_owner_test database")

def query(sql):
    result = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql],
        text=True, capture_output=True, timeout=30, check=True,
    )
    return result.stdout.strip()

codes = [
    "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
    "qwen_repeated_failure", "qwen_stuck_run", "synthetic_ci_workflow_failure",
]
prefix = "test:" + uuid4().hex
barrier = Barrier(len(codes))
# Deliberately widen the check/insert race in this disposable database.
query("""
create function public.test_inspector_insert_delay() returns trigger
language plpgsql as $$
begin
  if new.title = 'Проверка подтверждённого сигнала инфраструктуры агентов' then
    perform pg_sleep(0.5);
  end if;
  return new;
end $$;
create trigger test_inspector_insert_delay before insert on private.fam_agent_tasks
for each row execute function public.test_inspector_insert_delay();
""")

def enqueue(code):
    barrier.wait(timeout=15)
    return json.loads(query(
        "set role service_role; select public.enqueue_fam_agent_inspector_task("
        + "'" + code + "','" + prefix + ":" + code + "',1);"
    ))

try:
    with ThreadPoolExecutor(max_workers=len(codes)) as pool:
        results = list(pool.map(enqueue, codes))
    created = [result for result in results if result.get("task_created") is True]
    if len(created) != 1:
        raise AssertionError(f"Expected one task for concurrent signals, got {len(created)}")
    if any(result.get("task_created") is not False and result is not created[0] for result in results):
        raise AssertionError("Unexpected enqueue response")
    task_id = created[0]["task_id"]
    # Leave the fixture task terminal before subsequent isolated claim tests.
    query(f"update private.fam_agent_tasks set status='completed' where id='{task_id}'::uuid;")
    print("INSPECTOR_CONCURRENT_ADMISSION_PASSED: six distinct signals created one task.")
finally:
    query("drop trigger test_inspector_insert_delay on private.fam_agent_tasks; drop function public.test_inspector_insert_delay();")
