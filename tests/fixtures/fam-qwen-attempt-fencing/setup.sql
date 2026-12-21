-- Synthetic disposable PostgreSQL only.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema private;
create table private.fam_agent_tasks (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null, task_type text not null, title text not null,
  description text not null, priority text not null default 'normal',
  status text not null, source text not null, approval_required boolean not null,
  payload jsonb not null default '{}', max_attempts integer not null default 2,
  attempt_count integer not null default 0, available_at timestamptz not null default now(),
  claimed_by text, claimed_at timestamptz, lease_expires_at timestamptz,
  started_at timestamptz, finished_at timestamptz, result_summary text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table private.fam_agent_task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references private.fam_agent_tasks(id),
  event_type text not null, actor text not null, summary text not null,
  metadata jsonb not null default '{}'
);
grant usage on schema private to service_role;
grant select,insert,update,delete on all tables in schema private to service_role;
grant usage,select on all sequences in schema private to service_role;

-- Marker exists only in disposable CI fixtures.
create table private.fam_disposable_qwen_test_marker (id integer primary key);
