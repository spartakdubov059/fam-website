"""Real PostgreSQL concurrency rehearsal; disposable runner-local DB only."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import uuid

root = Path(__file__).resolve().parents[3]
db = "fam_staff_capacity_" + uuid.uuid4().hex[:12]
migration = (root / "supabase/migrations/20261202010000_fam_staff_queue_capacity.sql").read_text()
rollback = (root / "docs/sql/fam-staff-queue-capacity-rollback.sql").read_text()

def run(sql, expected=True):
    p = subprocess.run(["sudo", "-u", "postgres", "psql", "-X", "-qAt",
                        "-v", "ON_ERROR_STOP=1", "-d", db],
                       input=sql, text=True, capture_output=True, timeout=30)
    if expected is not None and (p.returncode == 0) != expected:
        raise AssertionError(p.stderr or p.stdout or "unexpected success")
    return p

def value(sql):
    return run(sql).stdout.strip()

subprocess.run(["sudo", "-u", "postgres", "createdb", db], check=True)
try:
    run("""create schema private;
    create table private.fam_agent_tasks(id uuid primary key default gen_random_uuid(),
      agent_key text not null, task_type text not null, status text not null,
      payload jsonb not null default '{}'::jsonb);
    grant usage on schema private to service_role;
    grant select,insert,update on private.fam_agent_tasks to service_role;
    insert into private.fam_agent_tasks(agent_key,task_type,status)
    select role, 'test_'||i, 'queued' from unnest(array['technical','quality','growth','safety',
    'database','orchestrator','moderation','technical']) with ordinality as x(role,i);""")
    # Refuse unsafe initial state without modifying rows or partially installing schema.
    run("update private.fam_agent_tasks set status='claimed' where task_type in ('test_1','test_2','test_3','test_4');")
    run(migration, expected=False)
    assert value("select count(*) from private.fam_agent_tasks where status='claimed';") == "4"
    assert value("select count(*) from information_schema.columns where table_schema='private' and table_name='fam_agent_tasks' and column_name='integration_slot';") == "0"
    run("update private.fam_agent_tasks set status='queued';")
    run(migration)
    # Eight different tasks compete for three slots using separate DB sessions.
    def claim(i):
        return run(f"set role service_role; update private.fam_agent_tasks set status='claimed' where task_type='test_{i}';", expected=None)
    with ThreadPoolExecutor(max_workers=8) as pool:
        attempts = list(pool.map(claim, range(1,9)))
    assert sum(p.returncode == 0 for p in attempts) == 3, [p.stderr for p in attempts]
    assert all(p.returncode == 0 or "fam_staff_capacity_exhausted" in p.stderr for p in attempts)
    assert value("select count(*) from private.fam_agent_tasks where status in ('claimed','in_progress');") == "3"
    assert value("select count(distinct integration_slot) from private.fam_agent_tasks where integration_slot is not null;") == "3"
    # Direct insertion and attempted slot manipulation cannot bypass the invariant.
    run("set role service_role; insert into private.fam_agent_tasks(agent_key,task_type,status) values ('growth','extra','in_progress');", expected=False)
    run("set role service_role; update private.fam_agent_tasks set integration_slot=1 where status='queued';")
    assert value("select count(*) from private.fam_agent_tasks where status='queued' and integration_slot is not null;") == "0"
    run("update private.fam_agent_tasks set status='completed' where id=(select id from private.fam_agent_tasks where status='claimed' limit 1);")
    run("set role service_role; update private.fam_agent_tasks set status='claimed' where id=(select id from private.fam_agent_tasks where status='queued' limit 1);")
    assert value("select count(*) from private.fam_agent_tasks where status='claimed';") == "3"
    # Transaction rollback releases the reservation; a new session still sees durable slots.
    run("begin; update private.fam_agent_tasks set status='completed' where status='claimed'; rollback;")
    assert value("select count(*) from private.fam_agent_tasks where status='claimed';") == "3"
    insert = """set role service_role;
    insert into private.fam_agent_tasks(agent_key,task_type,status,payload)
      values('technical','coder_patch_request','queued','{"task_key":"audit","event_code":"fixture","page_area":"other"}');"""
    with ThreadPoolExecutor(max_workers=2) as pool:
        dup = list(pool.map(lambda _: run(insert, expected=None), range(2)))
    assert sum(p.returncode == 0 for p in dup) == 1
    assert value("select count(*) from private.fam_agent_tasks where task_type='coder_patch_request';") == "1"
    before = value("select count(*) from private.fam_agent_tasks;")
    run(rollback)
    assert value("select count(*) from private.fam_agent_tasks;") == before
    run(migration)
    assert value("select count(*) from private.fam_agent_tasks where integration_slot is not null;") == "3"
    print("PASS: initial-state refusal, 8 concurrent claims/3 slots, no bypass, completion/restart/rollback, concurrent deduplication, reversible migration")
finally:
    subprocess.run(["sudo", "-u", "postgres", "dropdb", "--if-exists", db], check=True)
